// =====================================================================
//  Smash burger — buyurtmani Telegram'ga yuboruvchi Netlify funksiyasi
//  Manzil: POST /api/buyurtma
//
//  Bot tokeni va chat ID kodda YO'Q. Ular faqat Netlify muhit
//  o'zgaruvchilaridan olinadi:
//    TELEGRAM_BOT_TOKEN  — @BotFather bergan token
//    TELEGRAM_CHAT_ID    — buyurtmalar keladigan chat yoki guruh ID si
// =====================================================================

// Menyu va narxlar serverda ham saqlanadi: narxni brauzerdan olmaymiz,
// shunda hech kim soxta narx yuborib, Telegram'ga noto'g'ri summa jo'nata olmaydi.
// Saytdagi menyuni o'zgartirsangiz, shu ro'yxatni ham yangilang.
const MENYU = {
  "chizburger": { nom: "Chizburger (klassik)", narx: 34000 },
  "haggi": { nom: "Haggi", narx: 36000 },
  "big-haggi": { nom: "Big Haggi", narx: 40000 },
  "double-chizburger": { nom: "Double Chizburger", narx: 42000, dan: true },
  "klassik-lavash": { nom: "Klassik lavash (go‘shtli)", narx: 32000, dan: true },
  "myasnoy-doner": { nom: "Myasnoy doner", narx: 34000, dan: true },
  "qazili-hotdog": { nom: "Qazili hot-dog", narx: 28000, dan: true },
  "klab-sendvich": { nom: "Klab sendvich", narx: 32000 },
  "fri": { nom: "Fri kartoshkasi", narx: 14000, dan: true },
  "smash-moxito": { nom: "Smash Moxito", narx: 15000 },
  "salqin-ichimlik": { nom: "Salqin ichimlik (0,5 l)", narx: 8000, dan: true },
};

// Cheklovlar (saytdagi forma bilan bir xil)
const CHEKLOV = {
  ismMin: 2,
  ismMax: 50,
  izohMax: 300,
  tanaMax: 8000,     // so'rov hajmi, belgilar
  qatorMax: 30,      // savatdagi har xil taomlar soni
  soniMax: 99,       // bitta taomdan eng ko'p
  minVaqtMs: 3000,   // forma ochilgandan keyin kamida 3 soniya o'tishi kerak
};

// Spamdan oddiy himoya: bitta IP manzildan 10 daqiqada ko'pi bilan 5 ta urinish.
// Eslatma: bu hisob funksiya xotirasida turadi va funksiya qayta ishga
// tushganda nolga qaytadi. Oddiy himoya uchun shu yetarli.
const LIMIT = { soni: 5, oynaMs: 10 * 60 * 1000 };
const urinishlar = new Map();

const muhit = (nom) => globalThis.Netlify?.env?.get?.(nom) ?? process.env[nom];

const javob = (status, malumot) =>
  new Response(JSON.stringify(malumot), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

const xato = (status, matn) => javob(status, { ok: false, xato: matn });

// Telegram HTML rejimi uchun maxsus belgilarni xavfsiz qilish
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const som = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ") + " so‘m";

// Boshqaruv belgilarini olib tashlash (yangi qatordan tashqari)
const tozala = (s) =>
  typeof s === "string" ? s.replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u2028\u2029]/g, " ") : "";

function telefonniTekshir(qiymat) {
  let raqam = String(qiymat ?? "").replace(/\D/g, "");
  if (raqam.length === 9) raqam = "998" + raqam;
  if (!/^998\d{9}$/.test(raqam)) return null;
  return `+${raqam.slice(0, 3)} ${raqam.slice(3, 5)} ${raqam.slice(5, 8)} ${raqam.slice(8, 10)} ${raqam.slice(10, 12)}`;
}

function hozirgiVaqt() {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Asia/Tashkent",
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  }).format(new Date());
}

export default async (req, context) => {
  if (req.method !== "POST") {
    return xato(405, "Faqat POST so‘rovi qabul qilinadi.");
  }

  const token = muhit("TELEGRAM_BOT_TOKEN");
  const chatId = muhit("TELEGRAM_CHAT_ID");
  if (!token || !chatId) {
    console.error("TELEGRAM_BOT_TOKEN yoki TELEGRAM_CHAT_ID o‘rnatilmagan.");
    return xato(500, "Server hali sozlanmagan.");
  }

  // ---- So'rovni o'qish ----
  const tana = await req.text();
  if (tana.length > CHEKLOV.tanaMax) return xato(413, "So‘rov juda katta.");

  let d;
  try {
    d = JSON.parse(tana);
  } catch {
    return xato(400, "Noto‘g‘ri so‘rov.");
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) return xato(400, "Noto‘g‘ri so‘rov.");

  // ---- Spamga qarshi oddiy tekshiruvlar ----
  // 1) Yashirin «tuzoq» maydon: odam uni ko'rmaydi, bot esa to'ldiradi.
  //    Botga xato ko'rsatmaymiz — jimgina «qabul qilindi» deymiz.
  if (d.sayt) return javob(200, { ok: true });

  // 2) Forma juda tez yuborilgan bo'lsa — bu odatda bot.
  if (typeof d.t !== "number" || !Number.isFinite(d.t) || d.t < CHEKLOV.minVaqtMs) {
    return xato(400, "Forma juda tez yuborildi. Iltimos, qaytadan urinib ko‘ring.");
  }

  // 3) Bitta manzildan juda ko'p urinish.
  const ip = context?.ip || req.headers.get("x-nf-client-connection-ip") || "nomalum";
  const hozir = Date.now();
  const tarix = (urinishlar.get(ip) || []).filter((v) => hozir - v < LIMIT.oynaMs);
  if (tarix.length >= LIMIT.soni) {
    return xato(429, "Juda ko‘p urinish. Iltimos, birozdan so‘ng qayta urinib ko‘ring.");
  }

  // ---- Formani tekshirish ----
  const ism = tozala(d.ism).replace(/\s+/g, " ").trim();
  if (!ism) return xato(400, "Ismingizni kiriting.");
  if (ism.length < CHEKLOV.ismMin || ism.length > CHEKLOV.ismMax) {
    return xato(400, "Ism 2 tadan 50 tagacha belgidan iborat bo‘lsin.");
  }
  if (!/\p{L}/u.test(ism)) return xato(400, "Ismda harflar bo‘lishi kerak.");

  const telefon = telefonniTekshir(d.telefon);
  if (!telefon) return xato(400, "Telefon raqam noto‘g‘ri. Masalan: +998 90 123 45 67");

  const izoh = tozala(d.izoh ?? "")
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (izoh.length > CHEKLOV.izohMax) return xato(400, "Izoh 300 ta belgidan oshmasin.");

  // ---- Savatni tekshirish va summani serverda hisoblash ----
  if (!Array.isArray(d.taomlar) || d.taomlar.length === 0) return xato(400, "Savat bo‘sh.");
  if (d.taomlar.length > CHEKLOV.qatorMax) return xato(400, "Savatda taomlar juda ko‘p.");

  const birlashgan = new Map();
  for (const q of d.taomlar) {
    const id = typeof q?.id === "string" ? q.id : "";
    const soni = q?.soni;
    if (!Object.hasOwn(MENYU, id)) return xato(400, "Menyuda yo‘q taom yuborildi.");
    if (!Number.isInteger(soni) || soni < 1 || soni > CHEKLOV.soniMax) {
      return xato(400, "Taom soni noto‘g‘ri.");
    }
    birlashgan.set(id, Math.min(CHEKLOV.soniMax, (birlashgan.get(id) || 0) + soni));
  }

  let jami = 0;
  let jamiSoni = 0;
  let taxminiy = false;
  const qatorlar = [];
  let tartib = 1;
  for (const [id, soni] of birlashgan) {
    const t = MENYU[id];
    const summa = t.narx * soni;
    jami += summa;
    jamiSoni += soni;
    if (t.dan) taxminiy = true;
    qatorlar.push(`${tartib++}. ${esc(t.nom)} × ${soni} — ${som(summa)}${t.dan ? "*" : ""}`);
  }

  // ---- Telegram xabari ----
  const xabar = [
    "🍔 <b>Yangi buyurtma — Smash burger</b>",
    "",
    `👤 <b>Ism:</b> ${esc(ism)}`,
    `📞 <b>Telefon:</b> ${esc(telefon)}`,
    `📍 <b>Manzil / izoh:</b> ${izoh ? esc(izoh) : "—"}`,
    "",
    "🧾 <b>Buyurtma:</b>",
    ...qatorlar,
    "",
    `💰 <b>Jami:</b> ${som(jami)} (${jamiSoni} ta taom)`,
    ...(taxminiy ? ["<i>* narxi filialga qarab farq qilishi mumkin, eng kichik narx bilan hisoblandi</i>"] : []),
    "",
    `🕒 ${hozirgiVaqt()} (Toshkent vaqti)`,
  ].join("\n");

  // Faqat to'g'ri buyurtmalarni sanaymiz (xato kiritgan odam bloklanib qolmasin)
  tarix.push(hozir);
  urinishlar.set(ip, tarix);
  if (urinishlar.size > 5000) urinishlar.clear(); // xotira to'lib ketmasin

  try {
    const tg = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: xabar,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const natija = await tg.json().catch(() => ({}));
    if (!tg.ok || !natija.ok) {
      console.error("Telegram xatosi:", tg.status, natija.description || "");
      return xato(502, "Buyurtmani yuborib bo‘lmadi.");
    }
  } catch (e) {
    console.error("Telegram'ga ulanib bo‘lmadi:", e?.name || e);
    return xato(502, "Buyurtmani yuborib bo‘lmadi.");
  }

  return javob(200, { ok: true });
};

export const config = {
  path: "/api/buyurtma",
};
