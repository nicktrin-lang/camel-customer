// "You missed a booking request": sent to APPROVED partners who are NOT live when a customer asks
// for a car inside their area. They never see the request (only live partners do), so this tells
// them what they missed and exactly what is left to complete.
//
// Who gets it: approved, not admin, pickup within their radius, missing at least one live check
// (mirrors camel-portal lib/portal/computeLiveReadiness.ts), and either no cars listed yet or a
// listed car that fits. A partner whose cars don't fit would have missed it anyway.
// Limits: production only, never for nicktrin+ test customers, one email per partner per 24 h.
// Log and limit: missed_booking_emails (MISSED_BOOKING_EMAILS_SCHEMA.sql). No table, no email.

import { sendEmail, wrapBrand, coerceLocale, type Locale } from "@/lib/email";

type Db = any;

export type MissedRequest = {
  id: string;
  customer_email: string | null;
  pickup_address: string;
  pickup_lat: number;
  pickup_lng: number;
  pickup_at: string;
  passengers: number;
  suitcases: number;
  hand_luggage: number;
  vehicle_category_slug: string;
  vehicle_category_name: string;
};

type MissingKey = "address" | "fleet" | "currency" | "vat";
export type MissedPartner = { user_id: string; company: string; email: string; locale: Locale; distanceKm: number; missing: MissingKey[] };

const HOUR = 3600_000;
const hasText = (v: unknown) => String(v || "").trim().length > 0;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const r = (v: number) => (v * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function findMissedPartners(db: Db, req: MissedRequest): Promise<MissedPartner[]> {
  const { data: apps, error: appErr } = await db.from("partner_applications")
    .select("user_id, email, status").eq("status", "approved");
  if (appErr) throw new Error(appErr.message);
  const appMap = new Map<string, any>((apps || []).filter((a: any) => a.user_id).map((a: any) => [String(a.user_id), a]));
  const ids = Array.from(appMap.keys());
  if (!ids.length) return [];

  const [profiles, fleet] = await Promise.all([
    db.from("partner_profiles")
      .select("user_id, company_name, role, base_lat, base_lng, base_address, service_radius_km, default_currency, vat_number, communication_locale")
      .in("user_id", ids),
    db.from("partner_fleet")
      .select("user_id, category_slug, max_passengers, max_suitcases, max_hand_luggage").eq("is_active", true).in("user_id", ids),
  ]);
  if (profiles.error) throw new Error(profiles.error.message);
  if (fleet.error) throw new Error(fleet.error.message);

  const out: MissedPartner[] = [];
  for (const p of profiles.data || []) {
    const uid = String(p.user_id);
    if (["admin", "super_admin"].includes(String(p.role || "partner").trim())) continue;
    const email = String(appMap.get(uid)?.email || "").trim();
    // Without a map position or a radius we can't know the request was in their area.
    if (!email || p.base_lat == null || p.base_lng == null) continue;
    const radius = Number(p.service_radius_km);
    const distanceKm = haversineKm(req.pickup_lat, req.pickup_lng, Number(p.base_lat), Number(p.base_lng));
    if (!(radius > 0) || !(distanceKm <= radius)) continue;

    const cars = (fleet.data || []).filter((f: any) => String(f.user_id) === uid);
    const missing: MissingKey[] = [];
    if (!hasText(p.base_address)) missing.push("address");
    if (!cars.length) missing.push("fleet");
    if (!hasText(p.default_currency)) missing.push("currency");
    if (!hasText(p.vat_number)) missing.push("vat");
    if (!missing.length) continue; // live: they get the normal new-request email

    const fits = cars.some((f: any) => f.category_slug === req.vehicle_category_slug
      && Number(f.max_passengers || 0) >= req.passengers
      && Number(f.max_suitcases || 0) >= req.suitcases
      && Number(f.max_hand_luggage || 0) >= req.hand_luggage);
    if (cars.length && !fits) continue;

    out.push({ user_id: uid, company: String(p.company_name || "").trim(), email, locale: coerceLocale(p.communication_locale), distanceKm, missing });
  }
  return out;
}

const COPY: Record<Locale, {
  subject: string; heading: string; hello: string; intro: string; stillNeeded: string; closing: string; cta: string;
  vehicle: string; pickup: string; date: string; missing: Record<MissingKey, string>;
}> = {
  en: {
    subject: "You missed a booking request in your area", heading: "You missed a booking request", hello: "Hello",
    intro: "A customer has just asked for a car in your area. We couldn't send you the request because your registration isn't complete.",
    stillNeeded: "To receive the next one, you still need to:",
    closing: "Once this is done, your account goes live automatically and you'll be emailed about new requests in your area that match your cars.",
    cta: "Complete my registration", vehicle: "Vehicle", pickup: "Pickup", date: "Pickup date",
    missing: { address: "Add your base address", fleet: "Add your cars", currency: "Set your billing currency", vat: "Add your VAT / tax number" },
  },
  es: {
    subject: "Has perdido una solicitud de reserva en tu zona", heading: "Has perdido una solicitud de reserva", hello: "Hola",
    intro: "Un cliente acaba de solicitar un coche en tu zona. No hemos podido enviarte la solicitud porque tu registro no está completo.",
    stillNeeded: "Para recibir la próxima, todavía tienes que:",
    closing: "Cuando lo hagas, tu cuenta se activará automáticamente y te avisaremos por email de las nuevas solicitudes en tu zona que coincidan con tus coches.",
    cta: "Completar mi registro", vehicle: "Vehículo", pickup: "Recogida", date: "Fecha de recogida",
    missing: { address: "Añadir la dirección de tu base", fleet: "Añadir tus coches", currency: "Seleccionar tu moneda de facturación", vat: "Añadir tu NIF / número de IVA" },
  },
  fr: {
    subject: "Vous avez manqué une demande de réservation dans votre secteur", heading: "Vous avez manqué une demande de réservation", hello: "Bonjour",
    intro: "Un client vient de demander une voiture dans votre secteur. Nous n'avons pas pu vous transmettre la demande car votre inscription n'est pas terminée.",
    stillNeeded: "Pour recevoir la prochaine, il vous reste à :",
    closing: "Une fois ces étapes terminées, votre compte sera activé automatiquement et vous serez averti par email des nouvelles demandes de votre secteur correspondant à vos véhicules.",
    cta: "Terminer mon inscription", vehicle: "Véhicule", pickup: "Prise en charge", date: "Date de prise en charge",
    missing: { address: "Ajouter l'adresse de votre base", fleet: "Ajouter vos véhicules", currency: "Choisir votre devise de facturation", vat: "Ajouter votre numéro de TVA" },
  },
  it: {
    subject: "Hai perso una richiesta di prenotazione nella tua zona", heading: "Hai perso una richiesta di prenotazione", hello: "Salve",
    intro: "Un cliente ha appena richiesto un'auto nella tua zona. Non abbiamo potuto inviarti la richiesta perché la tua registrazione non è completa.",
    stillNeeded: "Per ricevere la prossima, devi ancora:",
    closing: "Una volta fatto, il tuo account verrà attivato automaticamente e riceverai un'email per le nuove richieste nella tua zona che corrispondono alle tue auto.",
    cta: "Completa la registrazione", vehicle: "Veicolo", pickup: "Ritiro", date: "Data di ritiro",
    missing: { address: "Aggiungere l'indirizzo della tua sede", fleet: "Aggiungere le tue auto", currency: "Impostare la valuta di fatturazione", vat: "Aggiungere la tua partita IVA" },
  },
  pt: {
    subject: "Perdeu um pedido de reserva na sua zona", heading: "Perdeu um pedido de reserva", hello: "Olá",
    intro: "Um cliente acabou de pedir um carro na sua zona. Não pudemos enviar-lhe o pedido porque o seu registo não está completo.",
    stillNeeded: "Para receber o próximo, ainda precisa de:",
    closing: "Assim que o fizer, a sua conta ficará ativa automaticamente e receberá um email sobre novos pedidos na sua zona que correspondam aos seus carros.",
    cta: "Concluir o meu registo", vehicle: "Veículo", pickup: "Recolha", date: "Data de recolha",
    missing: { address: "Adicionar a morada da sua base", fleet: "Adicionar os seus carros", currency: "Definir a sua moeda de faturação", vat: "Adicionar o seu NIF / número de IVA" },
  },
  de: {
    subject: "Sie haben eine Buchungsanfrage in Ihrer Umgebung verpasst", heading: "Sie haben eine Buchungsanfrage verpasst", hello: "Hallo",
    intro: "Ein Kunde hat gerade ein Auto in Ihrer Umgebung angefragt. Wir konnten Ihnen die Anfrage nicht senden, weil Ihre Registrierung nicht abgeschlossen ist.",
    stillNeeded: "Um die nächste zu erhalten, fehlt noch Folgendes:",
    closing: "Sobald dies erledigt ist, wird Ihr Konto automatisch aktiviert und Sie erhalten eine E-Mail bei neuen Anfragen in Ihrer Umgebung, die zu Ihren Fahrzeugen passen.",
    cta: "Registrierung abschließen", vehicle: "Fahrzeug", pickup: "Abholung", date: "Abholdatum",
    missing: { address: "Adresse Ihres Standorts hinzufügen", fleet: "Ihre Fahrzeuge hinzufügen", currency: "Abrechnungswährung festlegen", vat: "USt-IdNr. / Steuernummer hinzufügen" },
  },
};

const DATE_LOCALE: Record<Locale, string> = { en: "en-GB", es: "es-ES", fr: "fr-FR", it: "it-IT", pt: "pt-PT", de: "de-DE" };

export function buildMissedBookingEmail(p: MissedPartner, req: MissedRequest) {
  const c = COPY[p.locale] ?? COPY.en;
  const when = new Date(req.pickup_at);
  const date = Number.isNaN(when.getTime()) ? "—"
    : new Intl.DateTimeFormat(DATE_LOCALE[p.locale], { dateStyle: "long", timeZone: "Europe/Madrid" }).format(when);
  const row = (k: string, v: string) =>
    `<tr><td style="padding:6px 0;color:#666;">${esc(k)}</td><td style="padding:6px 0;text-align:right;font-weight:600;">${esc(v)}</td></tr>`;
  const portal = process.env.PORTAL_BASE_URL || "https://portal.camel-global.com";
  const body = `
    <p>${c.hello}${p.company ? ` ${esc(p.company)}` : ""},</p>
    <p>${c.intro}</p>
    <table style="width:100%;border-collapse:collapse;margin:16px 0;">
      ${row(c.vehicle, req.vehicle_category_name)}${row(c.pickup, req.pickup_address)}${row(c.date, date)}
    </table>
    <p style="font-weight:600;margin-bottom:4px;">${c.stillNeeded}</p>
    <ul style="margin-top:4px;">${p.missing.map((m) => `<li>${esc(c.missing[m])}</li>`).join("")}</ul>
    <p style="margin:24px 0;"><a href="${portal}/partner/login" style="background:#ff7a00;color:#fff;padding:12px 24px;text-decoration:none;font-weight:600;display:inline-block;">${c.cta}</a></p>
    <p>${c.closing}</p>`;
  return { subject: c.subject, html: wrapBrand(c.heading, body, p.locale) };
}

/** Never throws: a failure here must not affect the customer's booking request. */
export async function sendMissedBookingEmails(db: Db, req: MissedRequest) {
  try {
    if (process.env.VERCEL_ENV !== "production") return;
    if (/nicktrin\+/i.test(req.customer_email || "")) return;
    const partners = await findMissedPartners(db, req);
    if (!partners.length) return;

    const { data: recent, error } = await db.from("missed_booking_emails").select("partner_user_id")
      .is("error", null).gte("created_at", new Date(Date.now() - 24 * HOUR).toISOString());
    if (error) { console.error("missed-booking emails not sent, log unavailable:", error.message); return; }
    const already = new Set((recent || []).map((r: any) => String(r.partner_user_id)));

    await Promise.all(partners.filter((p) => !already.has(p.user_id)).map(async (p) => {
      const { data: log, error: logErr } = await db.from("missed_booking_emails")
        .insert({ request_id: req.id, partner_user_id: p.user_id, email: p.email, distance_km: Math.round(p.distanceKm), missing: p.missing })
        .select("id").single();
      if (logErr || !log) { console.error("missed-booking email not sent, log failed:", logErr?.message); return; }
      let outcome: Record<string, unknown>;
      try {
        const sent: any = await sendEmail({ to: p.email, ...buildMissedBookingEmail(p, req) });
        outcome = { sent_at: new Date().toISOString(), email_id: sent?.id ?? null };
      } catch (e: any) {
        outcome = { error: String(e?.message || e).slice(0, 300) };
      }
      const { error: upErr } = await db.from("missed_booking_emails").update(outcome).eq("id", log.id);
      if (upErr) console.error("missed-booking outcome not saved:", upErr.message);
    }));
  } catch (e: any) {
    console.error("missed-booking emails failed:", e?.message);
  }
}
