// Vietnamese and English text -> phonemes for VietTiny-TTS, without the 68 MB sea-g2p library.
// The lexicon (lexicon.txt.gz) is read off sea-g2p (Apache 2.0) and the Vietnamese number and symbol rules imitate it.
// data/vi/g2p.py is the same program in Python: change both, then run data/vi/test_g2p.py.

const DIGIT = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
const LETTER = { a: "a", b: "bê", c: "xê", d: "đê", đ: "đê", e: "e", f: "ép", g: "gờ", h: "hát", i: "i", j: "giây", k: "ca", l: "lờ", m: "mờ", n: "nờ", o: "ô", p: "phê", q: "qui", r: "rờ", s: "ét", t: "tê", u: "u", v: "vê", w: "vê kép", x: "ích", y: "y", z: "dét" };
const EN_LETTER = { a: "ˈeɪ", b: "bˈiː", c: "sˈiː", d: "dˈiː", e: "ˈiː", f: "ˈɛf", g: "dʒˈiː", h: "ˈeɪtʃ", i: "ˈaɪ", j: "dʒˈeɪ", k: "kˈeɪ", l: "ˈɛl", m: "ˈɛm", n: "ˈɛn", o: "ˈoʊ", p: "pˈiː", q: "kjˈuː", r: "ˈɑːɹ", s: "ˈɛs", t: "tˈiː", u: "jˈuː", v: "vˈiː", w: "dˈʌbəljˌuː", x: "ˈɛks", y: "wˈaɪ", z: "zˈiː" };
const UNIT = {
  km: "ki lô mét", m: "mét", cm: "xen ti mét", mm: "mi li mét", kg: "ki lô gam", g: "gam", mg: "mi li gam", l: "lít", ml: "mi li lít", ha: "héc ta",
  "km/h": "ki lô mét trên giờ", "m/s": "mét trên giây", m2: "mét vuông", "m²": "mét vuông", km2: "ki lô mét vuông", "km²": "ki lô mét vuông", m3: "mét khối", "m³": "mét khối",
  "%": "phần trăm", "°c": "độ xê", "°f": "độ ép", "°": "độ", đ: "đồng", "₫": "đồng", vnd: "việt nam đồng", vnđ: "việt nam đồng", $: "§usd", usd: "§usd", "€": "euro", eur: "euro",
  k: "nghìn", tr: "triệu", h: "giờ", p: "phút", s: "giây", gb: "gigabyte", mb: "megabyte", kb: "kilobyte", tb: "terabyte", v: "vôn", "cm²": "xen ti mét vuông", cm2: "xen ti mét vuông", "mm²": "mi li mét vuông", mm2: "mi li mét vuông", "cm³": "xen ti mét khối", cm3: "xen ti mét khối", dm: "đề xi mét", "cm/s": "xen ti mét trên giây", "km/s": "ki lô mét trên giây", "m/phút": "mét trên phút", "mg/ml": "mi li gam trên mi li lít", "mg/l": "mi li gam trên lít", "g/l": "gam trên lít", "mg/kg": "mi li gam trên ki lô gam", "kg/m³": "ki lô gam trên mét khối", "kg/m3": "ki lô gam trên mét khối", "g/cm³": "gam trên xen ti mét khối", kcal: "ki lô ca lo", kv: "ki lô vôn", "mmol/l": "mi li mol trên lít", db: "đề xi ben", "¥": "yên", "₹": "ru pi", "₩": "uôn", "฿": "bạt", w: "oát", kw: "ki lô oát", kwh: "ki lô oát giờ", hz: "héc", mhz: "mê ga héc", ghz: "gi ga héc", hp: "mã lực", "£": "bảng anh", mbps: "megabits per second",
};
const SPELL = { LAN: "lan", NLP: "en eo pi", OEM: "âu i em", UI: "iu ai" };
const ABBR = [
  [/\bTP\.?\s*HCM\b/gi, "thành phố hồ chí minh"], [/\bTP\.\s*(?=\p{Lu})/gu, "thành phố "], [/\bTPHCM\b/g, "thành phố hồ chí minh"], [/\bv\.v\.?/gi, "vân vân"],
  [/\bGS\.\s*TS\.?/g, "giáo sư tiến sĩ "], [/\bPGS\.\s*TS\.?/g, "phó giáo sư tiến sĩ "], [/\bTh\.?S\b\.?/g, "thạc sĩ"], [/\bTS\.\s*(?=\p{Lu})/gu, "tiến sĩ "], [/\bBS\.\s*(?=\p{Lu})/gu, "bác sĩ "],
  [/\bQ\.\s*(?=\d)/g, "quận "], [/\bP\.\s*(?=\d)/g, "phường "], [/\bSĐT\b/g, "số điện thoại"], [/\bzalo\b/gi, "da lô"], [/(?<=\p{Ll})(?=\p{Lu})/gu, " "],
  [/(nghìn|ngàn|triệu|tỷ|tỉ)\s?(?:\$|usd\b)/gi, "$1 đô la"], [/(nghìn|ngàn|triệu|tỷ|tỉ)\s?(?:₫|đ(?!\p{L})|vnđ\b|vnd\b)/giu, "$1 đồng"],
];
const SYMBOL = { "&": " và ", "+": " cộng ", "=": " bằng ", "@": " a còng ", "~": " khoảng ", "≈": " khoảng ", "≥": " lớn hơn hoặc bằng ", "≤": " nhỏ hơn hoặc bằng ", ">": " lớn hơn ", "<": " nhỏ hơn ", "×": " nhân ", "÷": " chia ", "²": " bình phương", "#": " thăng ", "%": " phần trăm ", "±": " cộng trừ " };
const ROMAN = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
const IS_ROMAN = "(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})";
// Chemical formulas: "CO₂", "H2SO4"
const FORMULA = /(?<![\w§-])(?=[A-Za-z]*\d)(?:(?:He|Li|Be|Ne|Na|Mg|Al|Si|Cl|Ca|Fe|Cu|Zn|Br|Ag|Au|Hg|Pb|Mn|Cr|Ni|Ti|Ba|Sn|H|B|C|N|O|F|P|S|K|I)\d{0,2}){2,}(?![\w-])/g;
const VI_ROMAN = "[Tt]hế kỷ|[Tt]hế kỉ|[Cc]hương|[Pp]hần|[Tt]ập|[Kk]hóa|[Hh]ạng|[Cc]ấp|[Qq]uý|[Kk]ỳ|[Kk]ì|[Ll]ần|[Vv]ua|[Đđ]ời|[Ll]oại|[Đđ]iều|[Kk]hoản|[Đđ]oạn|[Pp]hụ lục|[Tt]hứ|[Mm]ục";
// Plain replacements, the same list in data/vi/g2p.py
const VI_RULES = [
  [/(?<!\p{L})([Qq]uý) ([IVX]+|\d)\/((?:19|20)\d\d)(?!\d)/gu, "$1 $2 năm $3"],
  [/(\d)\s?o\s?C(?!\p{L})/gu, "$1°C"],
  [/\bNa\s?Cl\b/gu, "nờ a xê lờ"],
  [/(\d+)\/((?:19|20)\d\d)\/(?=\p{Lu}{2})/gu, "$1, $2, "],
  [/NĐ-CP(?!\p{L})/gu, "nghị định chính phủ"],
  [/QĐ-T\s?Tg(?!\p{L})/gu, "quyết định thủ tướng"],
  [/TT-(?=\p{Lu}{2})/gu, "thông tư "],
  [/NQ-(?=\p{Lu}{2})/gu, "nghị quyết "],
  [/(?<!\p{L})([Nn]gày) (\d{1,2})\s?[-–]\s?(?=\d{1,2}\/\d{1,2}(?!\d))/gu, "$1 $2 đến "],
  [/(?<![\d\/.,])(3[01]|[12]\d|0?[1-9])\/(1[0-2]|0?[1-9])\s?[-–]\s?(3[01]|[12]\d|0?[1-9])\/(1[0-2]|0?[1-9])(?![\d\/]|[.,]\d)/gu, "$1 tháng $2 đến $3 tháng $4"],
  [/(?<!\p{L})([Qq]uốc khánh|[Dd]ịp|[Đđ]ường|[Nn]ghỉ lễ|[Nn]ghỉ|[Kk]ỷ niệm|[Hh]ôm) (3[01]|[12]\d|0?[1-9])\/(1[0-2]|0?[1-9])(?![\d\/]|[.,]\d)/gu, "$1 $2 tháng $3"],
  [/-NQ\/(?=\p{Lu}{2})/gu, " nghị quyết "],
  [/(?<!\p{L})([Pp]hút (?:thứ )?\d+(?:\+\d+)?)'/gu, "$1"],
  [/(?<!\p{L})([Kk]ết thúc|[Dd]ẫn(?: trước)?)\s+(\d)\s?[-–]\s?(\d)(?!\d)/gu, "$1 $2 $3"],
  [/(?<![\w-])(\d\d)\s?-?([A-Z]{1,2}\d?)-(\d)(\d)(\d)\.(\d)(\d)(?!\d)/gu, "$1 $2, $3 $4 $5 $6 $7"],
  [/(?<!\p{L})([Tt]hứ) 1(?![\d\/.,:]*\d)/gu, "$1 nhất"],
  [/(?<!\p{L})([Tt]hứ) 4(?![\d\/.,:]*\d)/gu, "$1 tư"],
  [/(?<!\p{L})([Tt]háng \d{1,2}) ((?:19|20)\d\d)(?!\d)/gu, "$1 năm $2"],
  [/(\d)tr(\d)(?![\p{L}\d])/gu, "$1 triệu $2 trăm nghìn"],
  [/(\d)tr(\d{3})(?![\p{L}\d])/gu, "$1 triệu $2 nghìn"],
  [/(nghìn|triệu|tỷ) (?:VND|VNĐ|vnd|vnđ)(?!\p{L})/gu, "$1 đồng"],
  [/(?<![\d.,:])0(\d)(?=\s?h(?![\p{L}\d]))/gu, "$1"],
  [/(\d:\d\d):00(?!\d)/gu, "$1"],
  [/(?<![\d.,])0?(\d{1,2})p0?(\d{1,2})s(?![\p{L}\d])/gu, "$1 phút $2 giây"],
  [/(?<!'[^']*)(\d)'(?![\d\p{L}'])/gu, "$1 phút"],
  [/(\d)\s?oC(?!\p{L})/gu, "$1°C"],
  [/(\d)\s?°\s?K(?!\p{L})/gu, "$1 độ ca"],
  [/(\d[\d.,]*)\s?(\$|€|đ|₫|k|K|tr|[MGk]?[hH]z|cm|mm|kg|g|km|l|ml|m|°C|USD|VNĐ|VND)\s?[-–]\s?(?=\d[\d.,]*\s?\2(?![\p{L}\d]))/gu, "$1$2 đến "],
  [/(\d|\d\s?[cmk]?m)\s?[x×]\s?(?=\d)/gu, "$1 nhân "],
  [/\(\+(\d{1,3})\)\s?/gu, "+$1 "],
  [/(?<!\p{L})([Gg]ọi) (1)(1)([1-9])(?![\d.,]*\d|\s\d)/gu, "$1 1 1 $4"],
  [/#(?=\p{L})/gu, "hashtag "],
  [/√\s?/gu, "căn bậc hai của "],
  [/π/gu, " pi "],
  [/≠/gu, " khác "],
  [/∞/gu, " vô cực "],
];
const EN_RULES = [
  [/(\d\.\d+)\s?s\b/gu, "$1 seconds"],
  [/#(?=[A-Z]{2,}(?![A-Z\d-]))/gu, "hashtag "],
  [/#(?=[A-Za-z][a-z]|\d+[A-Z][a-z])/gu, "hashtag "],
  [/\bSARS-?\s?Co\s?V-?(?=\d)/gu, "sars cov "],
  [/\b([A-Z])\.(\d+)\.(\d+)\.(\d+)\b/gu, "$1 $2 point $3 point $4"],
  [/\b([A-Z]{2,})-(?=\d+\.\d)/gu, "$1 "],
  [/°\s?N(?![A-Za-z])/gu, "° north"],
  [/°\s?S(?![A-Za-z])/gu, "° south"],
  [/°\s?E(?![A-Za-z])/gu, "° east"],
  [/°\s?W(?![A-Za-z])/gu, "° west"],
  [/\bv(?=\d+\.\d)/gu, "version "],
  [/¥\s?(\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|trillion))?)/gu, "$1 yen"],
  [/₹\s?(\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|trillion))?)/gu, "$1 rupees"],
  [/₩\s?(\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|trillion))?)/gu, "$1 won"],
  [/₫\s?(\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|trillion))?)/gu, "$1 dong"],
  [/√\s?/gu, "square root of "],
  [/π/gu, " pi "],
  [/[Δ∆]\s?/gu, "delta "],
  [/≠/gu, " is not equal to "],
  [/∞/gu, " infinity "],
  [/A♯/gu, "§a sharp"],
  [/A♭/gu, "§a flat"],
  [/♯/gu, " sharp "],
  [/♭/gu, " flat "],
  [/\b(\d{4})\/(\d{2})\/(\d{2})\b/gu, "$1-$2-$3"],
  [/(?<![\d-])(\d{1,2})-(\d{1,2})-((?:1[6-9]|20)\d\d)(?![\d-])/gu, "$1/$2/$3"],
  [/(?<![\d\/])(\d{1,2}\/\d{1,2})\/([0-3]\d)(?![\d\/])/gu, "$1/20$2"],
  [/(?<![\d\/])(\d{1,2}\/\d{1,2})\/([4-9]\d)(?![\d\/])/gu, "$1/19$2"],
  [/\b12:00 noon\b/gu, "12 noon"],
  [/(\d:\d\d):00(?!\d)/gu, "$1"],
  [/(\d\.\d+):(\d+)/gu, "$1 to $2"],
  [/\b([Dd]ial|[Cc]all|[Tt]ext) (9)(1)(1)(?!\d)/gu, "$1 nine one one"],
  [/\b([Dd]ial|[Cc]all) 112(?!\d)/gu, "$1 one one two"],
  [/\b([Dd]ial|[Cc]all) 999(?!\d)/gu, "$1 nine nine nine"],
  [/& Co\b\.?/gu, "and Company"],
  [/\bApt\b\.?(?=\s?#?\d)/gu, "Apartment"],
  [/\bBldg\b\.?(?=\s?#?\d)/gu, "Building"],
  [/\bRm\b\.?(?=\s?#?\d)/gu, "Room"],
  [/\bSte\b\.?(?=\s?#?\d)/gu, "Suite"],
  [/(\d)\s?×\s?(\d[\d,.]*\d|\d)(?= (?:is|equals|gives|makes)\b)/gu, "$1 times $2"],
  [/\bNa\s?Cl\b/gu, "§nacl"],
  [/\bHCl\b/gu, "§hcl"],
  [/\bNa\s?OH\b/gu, "§naoh"],
];
const apply = (rules, s) => rules.reduce((t, [a, b]) => t.replace(a, b), s);
/** H₂O -> H2O; a written § would be taken for our own mark. */
const lowDigits = (s) => s.replace(/[₀-₉]/g, (c) => String(c.charCodeAt(0) - 0x2080));
const L = "\\p{L}";

const digits = (s) => [...s].map((c) => DIGIT[c]).join(" ");

function below1000(n, full) {
  const h = Math.floor(n / 100), t = Math.floor(n / 10) % 10, u = n % 10, out = [];
  if (h || full) out.push(DIGIT[h], "trăm");
  if (t > 1) out.push(DIGIT[t], "mươi");
  else if (t === 1) out.push("mười");
  else if (u && (h || full)) out.push("lẻ");
  if (u) out.push(u === 1 && t > 1 ? "mốt" : u === 5 && t ? "lăm" : DIGIT[u]);
  return out.join(" ");
}

/** Digit string -> words: 2026 -> "hai nghìn không trăm hai mươi sáu". */
export function integer(s) {
  if (s.length > 15) return digits(s);
  let n = Number(s);
  if (!n) return DIGIT[0];
  const names = ["", "nghìn", "triệu", "tỷ", "nghìn tỷ"], g = [];
  for (; n; n = Math.floor(n / 1000)) g.push(n % 1000);
  const out = [];
  for (let i = g.length - 1; i >= 0; i--) if (g[i]) out.push(below1000(g[i], i < g.length - 1), names[i]);
  return out.filter(Boolean).join(" ");
}

// A bare run of digits: phone numbers and codes are read digit by digit.
const plain = (s) => (s.length > 1 && s[0] === "0") || (s.length > 6 && !/000$/.test(s)) ? digits(s) : integer(s);
const fraction = (s) => (/^[1-9]\d$/.test(s) ? (s[1] === "0" ? digits(s) : `${DIGIT[s[0]]} ${s[1] === "5" ? "lăm" : s[1] === "1" && s[0] > 1 ? "mốt" : s[1] === "4" && s[0] > 1 ? "tư" : DIGIT[s[1]]}`) : digits(s));

const NUM = "\\d+(?:\\.\\d{3})+(?:,\\d+)?(?![\\d])|\\d+(?:,\\d{3}){2,}(?!\\d)|\\d+,000(?!\\d)|\\d+[.,]\\d+|\\d+";
function number(s) {
  if (/^\d+(\.\d{3})+(,\d+)?$/.test(s) && !/^0\d/.test(s)) {
    const [a, b] = s.split(",");
    return integer(a.replace(/\./g, "")) + (b ? " phẩy " + digits(b) : "");
  }
  if (/^\d+(,\d{3}){2,}$/.test(s) || /^[1-9]\d*,000$/.test(s)) return integer(s.replace(/,/g, ""));
  const m = /^(\d+)([.,])(\d+)$/.exec(s);
  if (m) return `${plain(m[1])} ${m[2] === "," ? "phẩy" : "chấm"} ${digits(m[3])}`;
  return /\./.test(s) ? digits(s.replace(/\./g, "")) : plain(s);
}

const day = (s) => integer(s), okDate = (d, m) => +d >= 1 && +d <= 31 && +m >= 1 && +m <= 12;
const roman = (s) => [...s].reduce((t, c, i) => t + (ROMAN[c] < (ROMAN[s[i + 1]] || 0) ? -ROMAN[c] : ROMAN[c]), 0);

const tidy = (s) =>
  s.replace(/\s+/g, " ").replace(/\s+([,.?!])/g, "$1").replace(/([,.?!])(?=[^\s,.?!])/g, "$1 ").replace(/([,.?!])(?:\s*[,.?!])+/g, (x) => (/\?/.test(x) ? "?" : /!/.test(x) ? "!" : /\./.test(x) ? "." : ",")).replace(/^[\s,.?!]+|[\s,]+$/g, "");

/** Fractions, codes, phone numbers, versions, scores, Roman numbers -> forms the rules below read well. */
function vietnameseForms(s) {
  const part = (a, b) => `${number(a)} phần ${b === "4" ? "tư" : integer(b)}`;
  s = apply(VI_RULES, s).replace(PRICE, (_, a, b) => `${a} một ${UNIT[b] || b}`);
  s = s.replace(NUMERAL_UP, (x, a, n) => (/^[LCDM]$/.test(n) ? x : `${a} ${integer(String(roman(n)))}`)).replace(NUMERAL_LOW, (_, a, n) => `${a} ${integer(String(roman(n.toUpperCase())))}`);
  s = s.replace(/(?<!\p{L})([Nn]ăm) (M[MDCLXVI]*)(?![\p{L}\d])/gu, (x, a, n) => (n.length > 1 ? `${a} ${integer(String(roman(n)))}` : x));
  s = s.replace(/(?<![\d/.,]|\d )([1-9])\/([2-9]|10)\s?(kg|g|m|l|cm|km|lít|tấn|cốc|chén|muỗng|thìa|gói|quả|trái|ổ|ly|giờ|tiếng|số|dân số|diện tích|chặng|quãng)(?!\p{L})/gu, (x, a, b, u) => (+a < +b ? `${part(a, b)} ${UNIT[u] || u}` : x));
  s = s.replace(/(?<![\d/.,])(\d+) ([1-9])\/([2-9])(?![\d/])/g, (x, n, a, b) => (+a < +b ? `${n} và ${part(a, b)}` : x));
  s = s.replace(/(?<!\p{L})([Nn]gày|[Mm]ùng) (\d{1,2})-(\d{1,2})(?![\d/-])/gu, (x, p, d, m) => (+d > +m && okDate(d, m) ? `${p} ${integer(d)} tháng ${integer(m)}` : x));
  s = s.replace(/(?<![\d.,+-])0\d+(?:[.-]\d+)+(?![.,-]?\d)/g, (x) => (x.replace(/[.-]/g, "").length > 7 && !/^\d\d[.-]\d\d[.-]\d{4}$/.test(x) ? x.split(/[.-]/).map(digits).join(", ") : x));
  s = s.replace(/(?<!\p{L})((?:OTP|PIN|[Mm]ã(?: \p{L}+)?|[Mm]ật khẩu|STK|[Tt]ài khoản|CCCD|CMND)(?: số)?(?: của (?:bạn|anh|chị|em|mình|tôi|quý khách))?(?: là|:)? ?)(\d{4,})(?![.,-]?\d)/gu, (_, a, n) => a + digits(n));
  s = s.replace(/(\d)\s?½/g, "$1 rưỡi").replace(/(\d+)?\s?([½⅓⅔¼¾⅛])/g, (_, n, f) => (n ? `${n} và ${VI_FRACTION[f]}` : " " + VI_FRACTION[f]));
  s = s.replace(/(?<!\p{L})([Kk]hoảng|[Gg]ần|[Hh]ơn|[Cc]hiếm|[Bb]ằng|[Cc]òn|[Đđ]ược|[Mm]ất|[Gg]iảm|[Tt]ăng|[Hh]ết|[Tt]hêm|[Cc]hỉ|[Dd]ùng)\s+([1-9])\/([2-8])(?![\d/])/gu, (x, a, b, c) => (+b < +c ? `${a} ${part(b, c)}` : x));
  s = s.replace(/\b([2-6])G\b/g, "$1 gờ").replace(/(?<!\d)(\d{1,2}(?::\d\d|\s?h(?:\d\d)?))\s?[-–—]\s?(?=\d{1,2}(?::\d\d|\s?h))/g, "$1 đến ").replace(/(?<![\d:.])(\d+):(\d)(?![\d:])/g, "$1 $2");
  s = s.replace(/(?<!\p{L})([Tt][ỉỷ] số(?: là)?|[Tt]hắng|[Tt]hua|[Hh]òa)\s+(\d{1,2})\s?[-–]\s?(?=\d{1,2}(?!\d))/gu, "$1 $2 ");

  // Codes: "INV-2026-144", "TK-30977"; but "A1-A5" is a range
  s = s.replace(/\b([A-Z])(\d+)\s?[-–]\s?\1(\d+)\b/g, "$1$2 đến $1$3");
  s = s.replace(/(?<![\p{L}\w§-])(?=[A-Z\d-]*[A-Z])(?=[A-Z\d-]*\d)[A-Z\d]+(?:-[A-Z\d]+)+(?![\p{L}\w-]|[.,]\d)/gu, (c) =>
    c.match(/[A-Z]+|\d+/g).map((x) => (!/\d/.test(x) || /^(?:19|20)\d\d$|^[1-9]\d?$|^[1-9]\d*00$/.test(x) ? x : digits(x))).join(" "));

  // Versions, "#4471", phone numbers in groups
  s = s.replace(/(?<![\d.,])\d+(?:\.\d+){2,}(?![\d,]*\d)/g, (x) =>
    /^\d{1,3}(?:\.\d{3})+$|^\d{1,2}\.\d{1,2}\.\d{4}$/.test(x) ? x : " " + x.split(".").map((y) => (y.length > 2 || y[0] === "0" ? digits(y) : y)).join(" chấm "));
  s = s.replace(/#(\d+(?:-\d+)*)(?!\d)/g, (_, n) => "số " + n.split("-").map((x) => (x.length > 3 || x[0] === "0" || n.includes("-") ? digits(x) : x)).join(", "));
  s = s.replace(/(?<![\d.,$€£:/-])\+?\d+(?: \d+)+(?![.,:/-]?\d|\s?%)/g, (x) => {
    const g = x.replace(/^\+/, "").split(" ");
    return g.join("").length < 8 || !/^[0+]/.test(x) ? x : (x[0] === "+" ? "cộng " : "") + g.map(digits).join(", ");
  });
  return s.replace(NUMERAL, (_, a, n) => `${a} ${integer(String(roman(n)))}`);
}

/** Written text -> words and , . ? ! only. "§usd" marks English letter names. */
export function normalize(text, caps = new Map(), known = new Map()) {
  let s = text.normalize("NFC").replace(/[\u200b-\u200d\ufeff]/g, "").replace(/[’‘]/g, "'").replace(/[\r\n]+/g, ". ");
  s = lowDigits(s).replace(/§/g, " mục ").replace(/https?:\/\//gi, "").replace(/(?<=\d)\s?mV(?!\p{L})/gu, " mi li vôn").replace(/(?<=\d)\s?mA(?!\p{L})/gu, " mi li am pe");
  s = s.replace(FILE, (_, a, x) => a.replace(/[_-]/g, " ").replace(/@/g, " a còng ").replace(/\//g, " trên ") + " chấm " + (/^j.*g$/i.test(x) ? "§jpg" : EN_FILE[x.toLowerCase()]));
  s = s.replace(/(?<=\d)\s?mAh\b/g, " mi li am pe giờ").replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (x) => x.replace("@", " a còng ").replace(/\./g, " chấm ").replace(/[_+-]/g, " "));
  s = s.replace(/\b(?:[a-z0-9-]+\.)+(?:com|vn|org|net|io|edu|gov|co)\b(\/[\w/.-]*)?/gi, (x) => x.replace(/\/$/, "").replace(/\./g, " chấm ").replace(/\//g, " trên ").replace(/-/g, " "));
  s = s.replace(FORMULA, (x) => x.match(/[A-Za-z]|\d+/g).map((c) => LETTER[c.toLowerCase()] || c).join(" "));
  for (const [a, b] of ABBR) s = s.replace(a, b);
  // Our own name: spelled in Vietnamese syllables, because the English ones run together
  s = s.replace(/\bviet\s?tiny(?:([\s-]?tts)\b|\b)/gi, (_, tts) => (tts ? "việt tai ni, ti ti ét" : "việt tai ni"));
  // Letters that run together when read in English: a short pause before the "TTS" of a name, and Vietnamese syllables
  s = s.replace(/(?<=\p{L})-tts\b/giu, ", TTS").replace(/(?<=[^\s.!?:]\s+)(\p{Lu}\p{L}*\p{Ll}) TTS\b/gu, "$1, TTS");
  s = s.replace(/\b(?:LAN|NLP|OEM|UI)\b/g, (w) => SPELL[w]);
  s = s.replace(/\bVN-?(?=\d)/g, "§vn "); // flight VN-215, not the country
  s = vietnameseForms(s);

  // Dates
  s = s.replace(/(ngày\s+)?\b(\d{1,2})([/.-])(\d{1,2})\3(\d{4})\b/giu, (x, p, d, _, m, y) => (okDate(d, m) ? `ngày ${day(d)} tháng ${day(m)} năm ${integer(y)}` : x));
  s = s.replace(/(ngày\s+)?\b(\d{4})-(\d{1,2})-(\d{1,2})\b/giu, (x, p, y, m, d) => (okDate(d, m) ? `ngày ${day(d)} tháng ${day(m)} năm ${integer(y)}` : x));
  s = s.replace(/(tháng\s+|quý\s+)?(?<![\d/])(\d{1,2})\/(\d{4})\b/giu, (x, p, m, y) => (+m >= 1 && +m <= 12 ? `${p || "tháng "}${day(m)} năm ${integer(y)}` : x));
  s = s.replace(/((?:ngày|mùng|hôm nay|hôm qua|ngày mai|sáng|trưa|chiều|tối|đêm|sáng nay|chiều nay|tối nay|rằm|lễ|từ|đến|trước|sau|chủ nhật|thứ (?:hai|ba|tư|năm|sáu|bảy|\d)),?\s+|\()?(?<![\d/.,])(\d{1,2})\/(\d{1,2})(?![\d/])/giu, (x, p, d, m) =>
    okDate(d, m) && x !== "24/7" && (p || (+d > 12 && !(d === "24" && m === "7"))) ? `${p || ""}${day(d)} tháng ${day(m)}` : `${p || ""}${plain(d)} trên ${plain(m)}`);

  // Times
  s = s.replace(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?\b/g, (x, h, m, c) => (+h < 25 && +m < 60 ? `${integer(h)} giờ ${integer(m)} phút${c ? ` ${integer(c)} giây` : ""}` : x));
  s = s.replace(/\b(\d{1,2})\s?[hg](\d{2})(?:\s?(?:p|ph|phút))?(?![\p{L}\d])/giu, (_, h, m) => `${integer(h)} giờ ${integer(m)} phút`);

  // A.R.G.U.S. -> ARGUS; groups like 505-127-5223 are numbers to dial, not ranges
  s = s.replace(/(?<![\p{L}.])(?:\p{Lu}\.){2,}\p{Lu}?(?!\p{L})/gu, (x) => x.replace(/\./g, "") + (/\.$/.test(x) ? " " : ""));
  s = s.replace(/(?<![\d.,])\d+(?:-\d+){2,}(?![.,]?\d)/g, (x) => x.split("-").map(digits).join(", "));

  // Money before the number, ranges, minus, metres written 1m75
  s = s.replace(new RegExp(`([$€£])\\s?(${NUM})(\\s?(?:nghìn|ngàn|triệu|tỷ|tỉ))?`, "g"), (_, c, n, k) => (k ? `${n}${k} ${c === "$" ? "đô la" : c === "€" ? "euro" : "bảng anh"}` : `${n} ${c}`));
  s = s.replace(/\b(\d)m(\d{1,2})\b(?!\s?[²2])/g, (x, a, b) => (/^[23]$/.test(b) ? x : `${DIGIT[a]} mét ${b.length === 1 ? DIGIT[b] : integer(b)}`));
  s = s.replace(/(?<![\d.])(\d{4})[ -](\d{4})(?!\.?\d)/g, (x, a, b) => (/^1[89]00$/.test(a) && !(+b > 1899 && +b < 2101) ? `${digits(a)} ${digits(b)}` : x));
  s = s.replace(/(?<![\d.])(0\d{2,3})[ .-](\d{3})[ .-](\d{3,4})(?!\.?\d)/g, (_, a, b, c) => `${digits(a)}, ${digits(b)}, ${digits(c)}`);
  s = s.replace(/(\d)\s[-−]\s(?=\d[\d.,]*\s?=)/g, "$1 trừ ");
  s = s.replace(/(\d(?:[\d.,]*\d)?\s?(?:%|h|k|km|kg|g|m|cm|đ|tr|triệu|tỷ)?)\s?[-–—]\s?(?=\d)/gu, "$1 đến ");
  s = s.replace(/(^|[\s(])[-−](?=\d)/g, "$1âm ").replace(/\+(?=\d{8})/g, " cộng ");

  // Numbers with units, then the rest
  const unit = Object.keys(UNIT).sort((a, b) => b.length - a.length).map((u) => u.replace(/[$/]/g, "\\$&")).join("|");
  s = s.replace(new RegExp(`(${NUM})(\\s?)(${unit})(?![\\p{L}\\d²³])`, "giu"), (x, n, gap, u) => {
    const v = UNIT[u.toLowerCase()];
    // "5 K" or "2 s" with a space is more often a letter than a unit
    if (gap && u.length === 1 && /[a-z]/i.test(u) && !/[mgl]/.test(u)) return `${number(n)} ${u}`;
    return ` ${number(n)} ${v} `;
  });
  s = s.replace(/(?<!\p{L})([Tt]hứ|[Tt]hế kỷ|[Cc]hương|[Pp]hần|[Tt]ập|[Kk]hóa|[Hh]ạng|[Cc]ấp|[Qq]uý|[Kk]ỳ|[Ll]ần|[Vv]ua|[Đđ]ời|[Ll]oại|[Đđ]iều)\s+([IVXL]+)(?!\p{L})/gu, (_, p, r) => `${p} ${integer(String(roman(r)))}`);
  s = s.replace(new RegExp(`(?<=${L})(?=\\d)|(?<=\\d)(?=${L})`, "gu"), " ");
  s = s.replace(new RegExp(NUM, "g"), (n) => ` ${number(n)} `);

  // Symbols and punctuation
  s = s.replace(/(?<=\p{L})\/(?=\p{L})/gu, " ").replace(/[ \t]x[ \t](?=(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)\b)/gu, " nhân ");
  s = s.replace(/\*+|_+/g, " ").replace(/[&+=@~≈≥≤><×÷²#%±]/g, (c) => SYMBOL[c]).replace(/\//g, " trên ");
  s = s.replace(/\s[-–—]+\s/g, ", ").replace(/[-–—]/g, " ").replace(/(?<!\p{L})'|'(?!\p{L})/gu, " ").replace(/…|\.{2,}/g, ".").replace(/[;:()[\]{}]/g, ",").replace(/[^\p{L}\p{M}\s,.?!§']/gu, " ");

  // Capitals: abbreviations unless the whole text is in capitals
  const shout = !/\p{Ll}/u.test(text) && /\p{Lu}{2,}\s+\p{Lu}{2,}/u.test(text);
  s = s.replace(new RegExp(`(?<![${L}§])\\p{Lu}{2,}(?!${L})`, "gu"), (w) => {
    const low = w.toLowerCase(), c = caps.get(w);
    if (shout || !/^[A-ZĐ]+$/.test(w)) return low;
    if (c === "*") return "§" + low;
    if (c && c !== "=") return c;
    if (c === "=" || (w.length > 3 && known.has(low))) return low;
    return [...low].map((x) => LETTER[x]).join(" ");
  });
  s = s.toLowerCase();
  s = s.replace(new RegExp(`(?<![${L}§'])[bcdfghjklmnpqrstvwxzđ](?![${L}'])`, "gu"), (c) => LETTER[c]);
  return tidy(s);
}

// ---- English sentences ----
const EN_ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const EN_ORD = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
const EN_TITLE = { Mr: "mister", Mrs: "missus", Ms: "miss", Dr: "doctor", Prof: "professor", Capt: "captain", Lt: "lieutenant", Sgt: "sergeant", St: "saint", vs: "versus", Jr: "junior", Sr: "senior" };
const EN_UNIT = {
  "km/h": "kilometer per hour", mph: "mile per hour", km: "kilometer", cm: "centimeter", mm: "millimeter", m: "meter", kg: "kilogram", g: "gram", mg: "milligram",
  lb: "pound", lbs: "pound", ft: "foot", ml: "milliliter", l: "liter", gb: "gigabyte", mb: "megabyte", kb: "kilobyte", tb: "terabyte", hz: "hertz", mhz: "megahertz",
  nm: "nanometer", "µm": "micrometer", "μm": "micrometer", kpa: "kilopascal", mpa: "megapascal", hpa: "hectopascal", kv: "kilovolt", mv: "millivolt", ma: "milliamp", gw: "gigawatt", cal: "calorie", kcal: "kilocalorie", "mmol/l": "millimole per liter", ppm: "part per million", "g/cm³": "gram per cubic centimeter", "g/cm3": "gram per cubic centimeter", "kg/m³": "kilogram per cubic meter", "kg/m3": "kilogram per cubic meter", "mg/l": "milligram per liter", "m/s²": "meter per second squared", "cm³": "cubic centimeter", cm3: "cubic centimeter", cm2: "square centimeter", "mg/kg": "milligram per kilogram", "l/min": "liter per minute",
  ghz: "gigahertz", kw: "kilowatt", hrs: "hour", hr: "hour", min: "minute", sec: "second", h: "hour", ms: "millisecond", kwh: "kilowatt hour", wh: "watt hour",
  mah: "milliamp hour", w: "watt", mw: "megawatt", v: "volt", db: "decibel", ha: "hectare", oz: "ounce", yd: "yard", mi: "mile", tsp: "teaspoon", tbsp: "tablespoon",
  hp: "horsepower", rpm: "revolution per minute", fps: "frame per second", mbps: "megabit per second", gbps: "gigabit per second", "m²": "square meter", m2: "square meter",
  "km²": "square kilometer", km2: "square kilometer", "cm²": "square centimeter", "sq ft": "square foot", "m³": "cubic meter", m3: "cubic meter",
  "m/s": "meter per second", "°c": "degree celsius", "°f": "degree fahrenheit", "°": "degree", "%": "percent",
};
const EN_SYMBOL = {
  "&": " and ", "+": " plus ", "=": " equals ", "@": " at ", "~": " about ", "≈": " about ", ">": " greater than ", "<": " less than ", "×": " times ",
  "÷": " divided by ", "#": " number ", "%": " percent ", "/": " slash ", "±": " plus or minus ", "≥": " greater than or equal to ", "≤": " less than or equal to ", "²": " squared ", "³": " cubed ",
};
// Written short forms: the second group only when the sentence goes on ("max. 5", not "I met Max.")
const EN_SHORT = { rm: "room",
  approx: "approximately", dept: "department", ave: "avenue", blvd: "boulevard", rd: "road", ln: "lane", govt: "government",
};
const EN_SHORT_MID = {
  max: "maximum", min: "minimum", est: "estimated", ref: "reference", vol: "volume", tel: "telephone", ext: "extension", fig: "figure", incl: "including",
  avg: "average", qty: "quantity", misc: "miscellaneous", etc: "et cetera", vs: "versus", fl: "floor", inc: "incorporated", ltd: "limited", corp: "corporation",
};
const EN_NAME = {
  Mt: "Mount", Ft: "Fort", Rev: "Reverend", Gov: "Governor", Sen: "Senator", Gen: "General", Pres: "President",
};
const EN_DAY = {
  Mon: "Monday", Tue: "Tuesday", Tues: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Thur: "Thursday", Thurs: "Thursday", Fri: "Friday",
};
const EN_FRACTION = {
  "½": "a half", "⅓": "one third", "⅔": "two thirds", "¼": "a quarter", "¾": "three quarters", "⅛": "one eighth", "1/2": "a half", "1/3": "one third",
  "2/3": "two thirds", "1/4": "a quarter", "3/4": "three quarters",
};
const EN_FILE = {
  pdf: "§pdf", png: "§png", jpg: "jay peg", jpeg: "jay peg", gif: "gif", zip: "zip", txt: "text", csv: "§csv", docx: "dock §x", doc: "dock", xlsx: "§xlsx", xls: "§xls",
  pptx: "§pptx", exe: "§exe", mp3: "§mp three", mp4: "§mp four", wav: "wave", html: "§html", json: "jason", xml: "§xml", js: "§js", py: "§py", conf: "conf", md: "§md",
};
const VI_FRACTION = {
  "½": "một phần hai", "⅓": "một phần ba", "⅔": "hai phần ba", "¼": "một phần tư", "¾": "ba phần tư", "⅛": "một phần tám", "1/2": "một phần hai", "1/3": "một phần ba", "2/3": "hai phần ba",
  "1/4": "một phần tư", "3/4": "ba phần tư",
};
const KINGS = /^(?:King|Queen|Pope|Henry|Elizabeth|Louis|Charles|George|Edward|James|William|Richard|Philip|Napoleon|John|Paul|Benedict|Pius|Catherine|Francis|Leo|Frederick|Nicholas|Peter)$/;
// A lone word with numbers ("Confirmed: 14:30") that Vietnamese writers do not use this way
const EN_ALONE = /^(?:arrival|arrives|balance|departs|departure|due|gate|noted|open|paid|ready|room|score|yes)$/;
const MONTHS = "January February March April May June July August September October November December".split(" ");
const EN_SMALL = "in|on|at|to|of|is|it|be|we|he|me|my|by|do|go|if|no|or|so|up|us|an|as|am|the|and|not|you|all|new|now|for|but|are|was|has|had|can|get|out|see|who|why|how|yes|oh|ok|pin";

const enDigits = (s) => [...s].map((c) => EN_ONES[c]).join(" ");
function enInteger(s) {
  if (s.length > 15) return enDigits(s);
  let n = Number(s);
  if (!n) return "zero";
  const names = ["", "thousand", "million", "billion", "trillion"], g = [];
  for (; n; n = Math.floor(n / 1000)) g.push(n % 1000);
  const out = [];
  for (let i = g.length - 1; i >= 0; i--) {
    const h = Math.floor(g[i] / 100), r = g[i] % 100;
    if (!g[i]) continue;
    if (h) out.push(EN_ONES[h], "hundred");
    if (r >= 20) out.push(EN_TENS[Math.floor(r / 10)]);
    if (r && (r < 20 || r % 10)) out.push(EN_ONES[r < 20 ? r : r % 10]);
    out.push(names[i]);
  }
  return out.filter(Boolean).join(" ");
}
const enOrdinal = (s) => enInteger(s).replace(/\w+$/, (w) => EN_ORD[w] || (/y$/.test(w) ? w.slice(0, -1) + "ieth" : w + "th"));
function enYear(s) {
  const a = +s.slice(0, 2), b = +s.slice(2);
  if (a === 20 && b < 10) return enInteger(s);
  return `${enInteger(String(a))} ${b === 0 ? "hundred" : b < 10 ? `oh ${EN_ONES[b]}` : enInteger(String(b))}`;
}
const enPlural = (w) => (/foot$/.test(w) ? w.replace(/foot$/, "feet") : / (?!per )/.test(w.replace(/^degree /, "")) && !/^\w+ per /.test(w) ? w + "s" : /hertz$|percent$|horsepower$/.test(w) ? w : w.replace(/^(\w+)(.*)$/, "$1s$2"));
const EN_NUM = "\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+\\.\\d+|\\d+";
function enNumber(s) {
  const [a, b] = s.replace(/,/g, "").split(".");
  const i = (a.length > 1 && a[0] === "0") || (a.length > 6 && s === a) ? enDigits(a) : enInteger(a);
  return b ? `${i} point ${enDigits(b)}` : i;
}

const either = (d) => Object.keys(d).sort((a, b) => b.length - a.length).map((k) => `[${k[0].toUpperCase()}${k[0]}]${k.slice(1)}`).join("|");
const GO = "(?=\\s+[\\p{Ll}\\d])";
const SHORT = new RegExp(`\\b(${either(EN_SHORT)})\\.${GO}`, "gu"), SHORT_MID = new RegExp(`\\b(${either(EN_SHORT_MID)})\\.${GO}`, "gu");
const NAME = new RegExp(`\\b(${Object.keys(EN_NAME).join("|")})\\.\\s+(?=[A-Z][a-z])`, "g"), DAY = new RegExp(`\\b(${Object.keys(EN_DAY).join("|")})\\.(\\s+[\\p{Ll}\\d]|,|\\s*$)`, "gu");
const FILE = new RegExp(`([\\w@/-]*\\w)\\.(${Object.keys(EN_FILE).sort((a, b) => b.length - a.length).join("|")})(?![\\w/])`, "gi");
const NUMERAL = new RegExp(`\\b(${KINGS.source.slice(4, -2)}|[Cc]hiến|[Gg]iai đoạn|[Vv]ùng|[Nn]hóm|[Mm]ục) ([IVX]+)(?![\\p{L}\\d])`, "gu"), WEEK = { ...EN_DAY, Sat: "Saturday", Sun: "Sunday" };
const PRICE = /(đ|₫|k|K|\$|€|VND|VNĐ|đồng|nghìn|ngàn|triệu|tr|USD)\/(kg|g|h|giờ|km|m²|m2|lít|l|người|tháng|ngày|năm|tuần|đêm|cái|chiếc|hộp|ly|suất|lượt|buổi|khóa|tiếng|phút|gói|chai|con|cuốn|vé|phần|bộ|đôi|căn|phòng)(?!\p{L})/gu;
const NUMERAL_UP = new RegExp(`(?<!\\p{L})(${VI_ROMAN})\\s+(${IS_ROMAN})(?![\\p{L}\\d])`, "gu"), NUMERAL_LOW = new RegExp(`(?<!\\p{L})(${VI_ROMAN})\\s+(?!(?:vi|xi)(?!\\p{L}))([ivx]{2,})(?![\\p{L}\\d])`, "gu");
const DAYS = new RegExp(`\\b(${Object.keys(WEEK).join("|")})\\.?\\s?[-–]\\s?(${Object.keys(WEEK).join("|")})\\b\\.?`, "g");

/** "Room no. 7", "approx. 20", "Mt. Everest": written out before the text is cut into sentences at the full stops. */
function expandShort(s) {
  s = s.replace(/\b[Rr]ef\.\s?no\b\.?/g, "reference number").replace(/\b([Nn])o(s?)\.\s?(?=\d)/g, "$1umber$2 ").replace(/\be\.g\.,?/gi, "for example,").replace(/\bi\.e\.,?/gi, "that is,");
  s = s.replace(/(\d\s?)([ap])\.m\.(?=\s+(?:[\p{Ll}\d]|[A-Z]{2,4}\b|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day))/gu, "$1$2m").replace(/(\d\s?)in\.(?=\s+[\p{Ll}\d])/gu, "$1inches");
  s = s.replace(/(\d\s?)(min|sec|hrs?|ft|lbs?|oz|yd)\.(?=\s+[\p{Ll}\d])/gu, "$1$2").replace(/\b[Ee]st\.\s(?=\d{4}\b)/g, "established ");
  s = s.replace(SHORT, (_, a) => EN_SHORT[a.toLowerCase()]).replace(SHORT_MID, (_, a) => EN_SHORT_MID[a.toLowerCase()]);
  s = s.replace(NAME, (_, a) => EN_NAME[a] + " ").replace(DAYS, (_, a, b) => `${WEEK[a]} to ${WEEK[b]}`).replace(DAY, (_, a, b) => EN_DAY[a] + (b.trim() ? b : "."));
  s = s.replace(/\b([A-Z][a-z]+) v\.\s+(?=[A-Z])/g, "$1 versus ");
  s = s.replace(/\b(Jan|Feb|Aug|Sept?|Oct|Nov|Dec)\.(?=\s*$|,)|(?<=\d(?:st|nd|rd|th)? )(Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec)\b\.?(?=\s\d{4}|[.,]|\s*$)/g, (x, a, b) =>
    MONTHS.find((m) => m.startsWith((a || b).slice(0, 3))) + (/\.$/.test(x) ? "." : ""));
  s = s.replace(/\b(Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec)\b\.?\s+(?=\d)/g, (_, a) => MONTHS.find((x) => x.startsWith(a.slice(0, 3))) + " ");
  s = s.replace(/\b(?!(?:The|At|In|On|To|From|Of|And|Near|Visit|By|For|With|Like)\b)([A-Z][a-z]+) (St|Dr)\.(?=\s+[A-Z]|\s*$)/g, (x, a, b, at, all) =>
    b === "St" || !all.slice(at + x.length).trim() ? `${a} ${b === "St" ? "Street" : "Drive"}.` : x);
  return s.replace(/(?<![A-Za-z.])((?:[A-Z]\.){2,})(?=\s+[\p{Ll}\d])/gu, (_, a) => a.replace(/\./g, ""));
}

function enFraction(x, a, b, of = false) {
  if (EN_FRACTION[x]) return EN_FRACTION[x];
  if (+a > 0 && +a < +b && +b === 10 && !of) return `${a} out of 10`;
  if (a === b && a.length === 1) return a === "4" ? `${a} ${b}` : `${a} out of ${b}`;
  return +a > 0 && +a < +b && (+b < 11 || /^(?:12|16|20|32|64)$/.test(b)) && b[0] !== "0" ? `${enInteger(a)} ${enOrdinal(b)}${+a === 1 ? "" : "s"}` : x;
}

/** Dates without a year, codes, phone numbers, fractions, sizes, Roman numbers -> forms the rules below read well. */
function englishForms(s, caps, known) {
  s = apply(EN_RULES, s).replace(FORMULA, (x) => x.match(/[A-Za-z]+|\d+/g).map((c) => (/\d/.test(c) ? c : "§" + c.toLowerCase())).join(" "));
  s = s.replace(new RegExp(`(?<![\\d:.,$€£/-])([1-9]|[12]\\d|3[01]) (${MONTHS.join("|")})\\b`, "g"), (_, d, m) => `${enOrdinal(d)} ${m}`);
  const whole = new RegExp(`^${IS_ROMAN}$`);
  s = s.replace(/\b(M[MDCLXVI]{3,})\b/g, (x) => (whole.test(x) && roman(x) >= 1500 && roman(x) < 2100 ? enYear(String(roman(x))) : x));
  s = s.replace(/(?<!\p{L})([IVX]+)(?= (?:century|centuries|dynasty)\b)/gu, (x) => enOrdinal(String(roman(x))));
  s = s.replace(/(?<![\p{L}-])(?=[IVX]{3})(X{0,3}(?:IX|IV|V?I{0,3}))(?![\p{L}\d'-])/gu, (x, a, at, all) => (/^[A-Z][a-z]+$/.test(all.slice(0, at).split(" ").at(-2) || "") ? x : enInteger(String(roman(x)))));
  s = s.replace(/\b([A-Z])\/([A-Z])\b/g, (_, a, b) => "§" + (a + b).toLowerCase()).replace(/\bUS\$/g, "$");
  if (s.includes("Ctrl")) s = s.replace(/\bDel\b/g, "delete").replace(/\bCtrl\b/g, "control");
  s = s.replace(/(\d)'(\d{1,2})"/g, "$1 foot $2").replace(/(§[ap]m\s+)(ET|PT|CT|MT)\b/g, (_, a, b) => a + "§" + b.toLowerCase());
  s = s.replace(/(?<![\d.])(\d{1,2})\.([0-5]\d)(?=\s?§[ap]m)/g, "$1:$2").replace(/(^|[\s(])[-−](?=[$€£])/g, "$1minus ").replace(/([$€£])(\d+)\s?[-–]\s?[$€£]?(?=\d)/g, "$2 to $1");
  // Versions: "6.5.0-14"
  s = s.replace(/(?<![\d.,])(\d+(?:\.\d+){2,})(-\d+)?(?![.,-]?\d)/g, (x, v, r) =>
    /^(?:\d{1,2}\.\d{1,2}\.(?:19|20)\d\d|\d{3}\.\d{3}\.\d{4})$/.test(x) ? x : " " + v.split(".").map((y) => (y.length > 2 || y[0] === "0" ? enDigits(y) : enInteger(y))).join(" point ") + (r ? " dash " + enNumber(r.slice(1)) : ""));
  s = s.replace(/(?<![\d/])(\d+\.\d)\/(\d{1,2})(?![\d/])/g, "$1 out of $2");
  s = s.replace(/\b(\d+)\s?¢/g, (_, n) => `${n} cent${n === "1" ? "" : "s"}`);

  // Fractions and dates such as "due 31/12"
  s = s.replace(/(\d+)?\s?([½⅓⅔¼¾⅛])/g, (_, n, f) => (n ? `${n} and ${EN_FRACTION[f]}` : " " + EN_FRACTION[f]));
  s = s.replace(/(?<![\d/.,])(\d+) (1\/2|1\/3|2\/3|1\/4|3\/4)(?![\d/])/g, (_, n, f) => `${n} and ${EN_FRACTION[f]}`);
  s = s.replace(/(?<![\d/.,])(\d)\/(\d{1,2})(?= of\b)/g, (x, a, b) => enFraction(x, a, b, true));
  s = s.replace(/(?<![\d/.,])(\d+) ([1-9]\d?)\/([2-9]|16)(?![\d/])/g, (x, n, a, b) => (+a < +b ? `${n} and ${enFraction(`${a}/${b}`, a, b)}` : x));
  s = s.replace(/(\b(?:[Oo]n|[Uu]ntil|[Ff]rom|[Dd]ue|[Aa]rriving|[Dd]ated?:?|[Ss]ince|[Ee]xpires?|[Ee]nds?|[Bb]efore|[Aa]fter|[Dd]elivered|[Ss]hipped:?|[A-Z][a-z]+day,?)\s)?(?<![\d/.,])(\d{1,2})\/(\d{1,2})(?![\d/]|\.\d)/g, (x, cue = "", a, b) => {
    const f = `${a}/${b}`;
    if (EN_FRACTION[f] && !/^on/i.test(cue)) return cue + EN_FRACTION[f];
    if (f === "24/7" || f === "9/11" || f === "50/50") return `${cue}${a} ${b}`;
    if (cue || (b.length === 2 && (+a > 12 || a[0] === "0" || b[0] === "0"))) {
      const [d, m] = +a > 12 ? [a, b] : [b, a];
      if (okDate(d, m)) return `${cue}${MONTHS[m - 1]} ${enOrdinal(d)}`;
    }
    return cue + enFraction(f, a, b);
  });
  s = s.replace(/(?<![\d.])(\d{1,2})\.(\d{1,2})\.((?:19|20)\d\d)(?!\.?\d)/g, (x, d, m, y) => (okDate(d, m) ? `${MONTHS[m - 1]} ${enOrdinal(d)}, ${y}` : x));

  // Times: "14:00-16:00", "9 am - 5 pm", "2h 15"; ratios: "16:9"
  s = s.replace(/(\d:\d\d|§[ap]m)\s*[-–—]\s*(?=\d)/g, "$1 to ");
  s = s.replace(/(?<![\d.,])(\d{1,2})\s?h\s?(\d{1,2})(?:\s?m(?:in)?)?\b/g, (_, h, m) => `${h} hour${h === "1" ? "" : "s"} ${m} minutes`);
  s = s.replace(/(?<![\d:.])(\d+):(\d{1,3}(?:,\d{3})+|\d(?![\d:]))/g, "$1 to $2");

  // Codes: "HP-V2-114", "INV-2026-144"
  const code = (c) => c.match(/[A-Z]+|\d+/g).map((x) => {
    const low = x.toLowerCase();
    if (/\d/.test(x)) return /^(?:19|20)[1-9]\d$/.test(x) ? enYear(x) : x[0] === "0" || (x.length > 2 && !/00$/.test(x)) ? enDigits(x) : enInteger(x);
    return x.length > 2 && (caps.get(x) === "=" || (x.length > 3 && known.has(low))) ? low : "§" + low;
  }).join(" ");
  s = s.replace(/\b([A-Z])(\d+)\s?[-–]\s?\1(\d+)\b/g, "$1$2 to $1$3");
  s = s.replace(/(?<![\w§-])(?=[A-Z\d-]*[A-Z])(?=[A-Z\d-]*\d)[A-Z\d]+(?:-[A-Z\d]+)+(?![\w-])/g, code);
  s = s.replace(/\b(?=[A-Z\d]*\d)(?=[A-Z\d]*[A-Z])[A-Z\d]{8,}\b|(?<=\b[Ff]light )[A-Z\d]{2}\d{2,4}\b/g, code).replace(/\b([2-6])G\b/g, "$1 §g").replace(/\b([AI])(?=\d)/g, (_, a) => `§${a.toLowerCase()} `);

  // Digits to be read one by one: phone numbers, "#4471", "2026-0417"
  const list = (g) => g.map(enDigits).join(", ");
  s = s.replace(/(?<![\d.,])[1-9]\d{0,2}(?: 000)+(?![\d.,]*\d)/g, (x) => x.replace(/ /g, ""));
  s = s.replace(/(?<!\d)\(?(\d{3})\)?[ .-]\s?(\d{3})[.-](\d{4})(?!\d)/g, (_, a, b, c) => list([a, b, c]));
  s = s.replace(/(?<![\w.,$€£:/-])\+?\d+(?: \d+)+(?![.,:/-]?\d|\s?%)/g, (x) => {
    const g = x.replace(/^\+/, "").split(" ");
    if (g.join("").length < 7 || (g.length < 3 && !/^[0+]/.test(x)) || g.every((y) => /^(?:19|20)\d\d$/.test(y))) return x;
    return (x[0] === "+" ? "plus " : "") + list(g);
  });
  s = s.replace(/(#|\b(?:(?:PIN|ID|[Cc]ode|[Pp]asscode|[Rr]eference)(?: is|:)?|[Nn]umber|(?:ends|ending) (?:in|with))\s)(\d{4,})(?![.,-]?\d)/g, (_, a, n) => a + enDigits(n));
  s = s.replace(/\b([Nn]umber|Law) (\d+)-(\d{3,})(?![.,:-]?\d)/g, (_, w, a, b) => `${w} ${list([a, b])}`);
  s = s.replace(/(?<![\d.,$€£:-])(\d+)-(\d+)(?![.,:-]?\d)/g, (x, a, b) => {
    const years = [a, b].every((y) => /^(?:18|19|20)\d\d$/.test(y));
    return (b[0] === "0" && b.length > 1) || (!years && (Math.min(a.length, b.length) > 3 || b.length > 4 || (a.length === 3 && b.length === 4) || (a.length === 4 && b.length < 4))) ? list([a, b]) : x;
  });

  // Sizes and sums
  s = s.replace(/(\d)\s?−\s?(?=\d)|(\d)\s-\s(?=\d[\d.,]*\s?=)/g, (_, a, b) => (a || b) + " minus ");
  if (!s.includes("=")) s = s.replace(/\s?×\s?(?=\d)|(?<=\d)\s?x\s?(?=\d)/g, " by ");

  // "Henry VIII", "World War II"
  s = s.replace(/\b(War|Part|Chapter|Phase|Type|Volume|Act) I(?=\s+(?:and|or|to|is|was)\b|[,.;:!?)]|$)/g, "$1 one");
  return s.replace(/\b(?!(?:The|An|My|His|Her|This|That|And|With|Her)\b)([A-Z][a-z]+) (?=[IVX]{2}|[IVXL]{3})((?:XL|L)?X{0,3}(?:IX|IV|V?I{0,3}))(?![\w'-])/g, (_, a, n) =>
    KINGS.test(a) ? `${a} the ${enOrdinal(String(roman(n)))}` : `${a} ${enInteger(String(roman(n)))}`);
}

/** English text -> words, "§abc" (letter names) and , . ? ! only. */
export function normalizeEnglish(text, caps = new Map(), known = new Map()) {
  let s = text.normalize("NFC").replace(/[\u200b-\u200d\ufeff]/g, "").replace(/[’‘`]/g, "'").replace(/[\r\n]+/g, ". ");
  s = expandShort(lowDigits(s).replace(/§/g, " section ").replace(/https?:\/\//gi, "")).replace(FILE, (_, a, x) => a.replace(/[_-]/g, " ").replace(/@/g, " at ").replace(/\//g, " slash ") + " dot " + EN_FILE[x.toLowerCase()]);
  s = s.replace(/\b(?:[\w.+-]+@)?(?:[a-z0-9-]+\.)+(?:com|vn|org|net|io|edu|gov|co|ai|dev|sh|app|uk|info|xyz|ly|tv|eu)\b(?:\/[\w/.-]*)?/gi, (x) => x.replace(/[/.]+$/, "").replace(/^www\./i, "§www.").replace(/@/g, " at ").replace(/\./g, " dot ").replace(/\//g, " slash ").replace(/[_+-]/g, " ") + (/\.$/.test(x) ? "." : ""));
  s = s.replace(/\be\.g\.,?/gi, "for example").replace(/\bi\.e\.,?/gi, "that is").replace(/\betc\b\.?/gi, "et cetera").replace(/(?<=\d)\s?([ap])(\.?)m\b(\.?)/gi, (x, a, b, c, at, all) => ` §${a.toLowerCase()}m${c && (!b || !all.slice(at + x.length).trim()) ? "." : ""} `);
  s = s.replace(/\b([A-Z][a-z]+) St\b(?!\.?\s+[A-Z])\.?/g, "$1 Street").replace(/\b(Mrs?|Ms|Dr|Prof|Capt|Lt|Sgt|St|vs|Jr|Sr)\b\.?/g, (_, a) => EN_TITLE[a]);
  s = s.replace(/\b(Ave(?! Maria)|Blvd|Rd|Ln|[Dd]ept|[Aa]pprox)\b/g, (_, a) => EN_SHORT[a.toLowerCase()]).replace(/(?<=\d(?:st|nd|rd|th) )fl\b/g, "floor");
  s = s.replace(/(?<![A-Za-z.])(?:[A-Z]\.){2,}[A-Z]?(?![A-Za-z])/g, (x) => x.replace(/\./g, "") + (/\.$/.test(x) ? " " : ""));
  s = englishForms(s, caps, known);

  // Dates and times
  s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (x, y, m, d) => (+m >= 1 && +m <= 12 && +d <= 31 ? `${MONTHS[m - 1]} ${enOrdinal(d)}, ${enYear(y)}` : x));
  s = s.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (x, a, b, y) => {
    const [m, d] = +a > 12 ? [b, a] : [a, b];
    return +m >= 1 && +m <= 12 && +d >= 1 && +d <= 31 ? `${MONTHS[m - 1]} ${enOrdinal(d)}, ${enYear(y)}` : x;
  });
  s = s.replace(new RegExp(`\\b(${MONTHS.join("|")})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:.,]*\\d)`, "g"), (x, m, d) => `${m} ${enOrdinal(d)}`);
  s = s.replace(new RegExp(`\\b(${MONTHS.join("|")})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(?=\\d{4}\\b)`, "g"), (x, m, d) => `${m} ${enOrdinal(d)}, `);
  s = s.replace(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)(\s?§[ap]m)?/g, (x, h, m, c, p) =>
    +h < 25 && +m < 60 ? `${enInteger(h)} ${m === "00" ? (p ? "" : "o'clock") : m[0] === "0" ? `oh ${EN_ONES[+m]}` : enInteger(m)}${c ? ` and ${enInteger(c)} seconds` : ""}${p || ""}` : x);

  // Ordinals, decades, money, ranges, fractions
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, (_, n) => enOrdinal(n));
  s = s.replace(/(?<![\d.,])'?(\d{2}|1[1-9]\d0|20\d0)'?s\b/g, (_, n) => (n.length === 4 ? enYear(n) : enInteger(n)).replace(/y$/, "ie") + "s");
  s = s.replace(new RegExp(`([$€£])\\s?(${EN_NUM})(?:\\s?(thousand|million|billion|trillion|k|m|bn|b)\\b)?`, "gi"), (_, c, n, k) => {
    const [one, sub] = { $: ["dollar", "cent"], "€": ["euro", "cent"], "£": ["pound", "penny"] }[c];
    if (k) return `${enNumber(n)} ${{ k: "thousand", m: "million", bn: "billion", b: "billion" }[k.toLowerCase()] || k} ${one}s`;
    const [a, b] = n.replace(/,/g, "").split(".");
    const w = `${enInteger(a)} ${one}${+a === 1 ? "" : "s"}`;
    return b && b.length === 2 && +b ? `${+a ? w + " and " : ""}${enInteger(b)} ${+b === 1 ? sub : sub === "penny" ? "pence" : sub + "s"}` : b && +b ? `${enNumber(n)} ${one}s` : w;
  });
  s = s.replace(/\b1\/2\b/g, " a half ").replace(/\b1\/4\b/g, " a quarter ").replace(/\b3\/4\b/g, " three quarters ");
  s = s.replace(/(?<![\d.])\d+(?:-\d+){2,}(?![.,]?\d)/g, (x) => (/^\d{1,2}(?:-[1-9]?\d)+$/.test(x) ? x.replace(/-/g, " ") : x.split("-").map(enDigits).join(", ")));
  s = s.replace(/(\d)\s?[-–—]\s?(?=\d)/g, "$1 to ").replace(/(^|[\s(])[-−](?=\d)/g, "$1minus ");

  // Numbers with units, years, the rest
  const unit = Object.keys(EN_UNIT).sort((a, b) => b.length - a.length).join("|");
  s = s.replace(new RegExp(`(?<![\\d.,])(${EN_NUM})\\s?(${unit})(?![\\p{L}\\d])`, "giu"), (_, n, u) => ` ${enNumber(n)} ${n === "1" ? EN_UNIT[u.toLowerCase()] : enPlural(EN_UNIT[u.toLowerCase()])} `);
  s = s.replace(/(?<=\p{L})(?=\d)|(?<=\d)(?=\p{L})/gu, " ");
  s = s.replace(/(?<![\d.,])(1[1-9]\d\d|20\d\d)(?!\d|[.,]\d)/g, (y) => ` ${enYear(y)} `);
  s = s.replace(new RegExp(EN_NUM, "g"), (n) => ` ${enNumber(n)} `);

  // Symbols and punctuation; apostrophes stay inside words
  s = s.replace(/[*_]+/g, " ").replace(/[&+=@~≈><×÷#%/±≥≤²³]/g, (c) => EN_SYMBOL[c]).replace(/\s[-–—]+\s|—/g, ", ").replace(/[-–−]/g, " ");
  s = s.replace(/…|\.{2,}/g, ".").replace(/[;:()[\]{}]/g, ",").replace(/(?<!\p{L})'|'(?!\p{L})/gu, " ").replace(/[^\p{L}\p{M}\s,.?!§']/gu, " ");
  s = s.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, " ");

  // Capitals: letter names, unless it is a word or the whole text is in capitals
  const shout = !/\p{Ll}/u.test(text) && /\p{Lu}{2,}\s+\p{Lu}{2,}/u.test(text), small = new RegExp(`^(?:${EN_SMALL})$`);
  s = s.replace(/(?<![\p{L}§'])\p{Lu}{2,}(?![\p{L}'])/gu, (w) => {
    const low = w.toLowerCase();
    if (shout || !/^[A-Z]+$/.test(w)) return low;
    if (w === "US" || w === "IT") return "§" + low;
    return small.test(low) || caps.get(w) === "=" || (w.length > 3 && known.has(low)) ? low : "§" + low;
  });
  s = s.toLowerCase().replace(/(?<![\p{L}§'])[b-hj-z](?![\p{L}'])/gu, "§$&");
  return tidy(s);
}

// Sounds that only occur in English readings ("ây" is əɪ, so a bare ɪ after ə does not count).
const EN_SOUND = /[æɚɑʌʒθðɾɡʊᵻɐd]|(?<!t)ʃ|[iuɔɜ]ː|aɪ|eɪ|ɔɪ|(?<!ə)ɪ/;
const VI_MARK = /[\u0300\u0301\u0302\u0303\u0306\u0309\u031b\u0323đ]/;
const WORD = /§[a-z]+|[\p{L}\p{M}]+(?:'\p{L}+)*|[,.?!]/gu;
const SYLLABLE = /^(ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdđghklmnprstvx])?[aeiouy]{1,3}(ch|nh|ng|[cmnpt])?$/;
const LETTERS = "\0abcdefghijklmnopqrstuvwxyz'";
const plainLetters = (w) => w.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d");

export class G2P {
  /** lexicon: the unpacked text of lexicon.txt.gz. ort, letters: ONNX Runtime and a session of letters.onnx, for unlisted words. */
  constructor(lexicon, ort = null, letters = null) {
    const [words, caps, sounds, cost, two] = lexicon.split("\n\n");
    this.words = new Map(words.split("\n").map((l) => { const [w, ...p] = l.split("\t"); return [w, p]; }));
    this.caps = new Map(caps.trim().split("\n").map((l) => l.split("\t")));
    this.sounds = [...(sounds || "").trimEnd()];
    // Cost of each Vietnamese word, "học sinh" as well as "học"; English words with two readings and the weights that choose.
    const rows = (s) => (s ? s.trim().split("\n").map((l) => l.split("\t")) : []);
    this.cost = new Map(rows(cost).map(([w, c]) => [w, +c]));
    this.two = new Map(rows(two).filter((r) => r.length === 4).map(([w, a, b, s]) => [w, [a, b, +s]]));
    this.weight = new Map(rows(two).filter((r) => r.length === 2).map(([k, v]) => [k, +v]));
    Object.assign(this, { ort, letters, learned: new Map() });
  }

  /** Text -> sentences; "Dr. Smith" and "TP. Huế" are not split. */
  sentences(text) {
    text = text.replace(/[^\n]+/g, (x) => (VI_MARK.test(x.normalize("NFD")) ? x : expandShort(x)));
    return text.split(/(?<=[.!?…])(?<!(?<!\p{L})(?:Mrs?|Ms|Dr|Prof|Gen|Capt|Lt|Sgt|St|vs|TP|GS|PGS|TS|Th\.?S|BS|Q|P)\.)\s+|\n+/u).filter((s) => /[\p{L}\d]/u.test(s));
  }

  isEnglish(text) {
    const w = text.normalize("NFC").replace(/[’‘]/g, "'").replace(/(?<=\p{Ll})(?=\p{Lu})/gu, " ").toLowerCase().match(/[\p{L}\p{M}]+(?:'\p{L}+)*/gu) || [];
    if (w.filter((x) => VI_MARK.test(x.normalize("NFD"))).length > w.length / 10) return false;
    const n = w.filter((x) => { const e = this.words.get(x); return x.includes("'") || (e ? !!e[1] || EN_SOUND.test(e[0]) : x.length > 2); }).length;
    if (w.length === 1 && /\d/.test(text) && (EN_ALONE.test(w[0]) || (n && /^[a-z]{3,}ed$/.test(w[0])))) return true;
    if (w.length < 3 && n === 1 && /\d/.test(text) && /^it('s)?$/.test(w[0])) return true;
    return n > 1 && n >= 0.6 * w.length;
  }

  /** For each sentence [is it English, does it take the English style]. One word such as "Hello!" or "Total: 42" goes with the English next to it. */
  languages(sentences) {
    const en = sentences.map((x) => this.isEnglish(x)), out = [];
    sentences.forEach((x, i) => {
      const w = x.match(/[\p{L}\p{M}]+(?:['’]\p{L}+)*/gu) || [];
      const near = !en[i] && w.length < 2 && !VI_MARK.test(x.normalize("NFD")) && (en.slice(Math.max(i - 1, 0), i + 2).some(Boolean) || (i > 0 && out[i - 1][1]));
      const e = near && w.length ? this.words.get(w[0].toLowerCase()) : null;
      out.push([en[i] || (near && (!e || !!e[1] || EN_SOUND.test(e[0]))), en[i] || near]);
    });
    return out;
  }

  normalize(text) {
    const s = this.sentences(text), l = this.languages(s);
    return s.map((x, i) => (l[i][0] ? normalizeEnglish : normalize)(x, this.caps, this.words)).join(" ");
  }

  /** [phonemes, does it take the English style] of every sentence. */
  styled(text) {
    const s = this.sentences(text);
    return this.languages(s).map(([en, style], i) => [this.phonemize(s[i], en), style]).filter(([p]) => /[^\s,.?!]/.test(p));
  }

  /** Dictionary entry [sounds, sounds between English words], possessives and learned words included. */
  entry(w) {
    const e = this.words.get(w) || this.learned.get(w);
    if (e || !/'s$/.test(w)) return e;
    const b = this.entry(w.slice(0, -2)), p = b && (b[1] || b[0]);
    return p && [p + (/(?:[szʃʒ])$/.test(p) ? "ᵻz" : /[ptkfθ]$/.test(p) ? "s" : "z")];
  }

  /** Ask the letters model about words that are in no list. Without a model they are pieced together by guess(). */
  async learn(text) {
    if (!this.letters) return;
    const all = this.sentences(text), l = this.languages(all);
    for (const [i, s] of all.entries()) {
      const en = l[i][0];
      for (const w of (en ? normalizeEnglish : normalize)(s, this.caps, this.words).match(WORD) || []) {
        const x = plainLetters(w).replace(/'s$/, ""), key = w.replace(/'s$/, "");
        if (this.entry(w) || !/^[a-z'’]{2,30}$/.test(x) || (!en && !/^[a-z]{4,}$/.test(key))) continue;
        const ids = BigInt64Array.from([...x], (c) => BigInt(LETTERS.indexOf(c)));
        const { data, dims } = (await this.letters.run({ letters: new this.ort.Tensor("int64", ids, [1, ids.length]) })).sounds;
        let out = "", last = 0;
        for (let t = 0, k = dims[2]; t < dims[1]; t++) {
          let best = 0;
          for (let c = 1; c < k; c++) if (data[t * k + c] > data[t * k + best]) best = c;
          if (best && best !== last) out += this.sounds[best - 1];
          last = best;
        }
        if (out) this.learned.set(key, [out]);
      }
    }
  }

  /** A word that is not in the lexicon: the fewest known pieces, longest first; single letters by name. */
  guess(w) {
    const n = w.length, best = Array(n + 1).fill(null);
    best[n] = [0, []];
    for (let i = n - 1; i >= 0; i--)
      for (let j = n; j > i; j--) {
        const part = w.slice(i, j), e = j - i > 1 && this.words.get(part);
        if (!best[j] || (j - i > 1 && !e)) continue;
        const cost = best[j][0] + (e ? 1 + 1 / (j - i) : 2.2);
        if (!best[i] || cost < best[i][0]) {
          const p = e ? e[1] || e[0] : (LETTER[part] || "").split(" ").map((x) => (this.words.get(x) || [""])[0]).join(" ");
          best[i] = [cost, [p, ...best[j][1]]];
        }
      }
    return best[0][1].filter(Boolean).join(" ");
  }

  /** "I read it yesterday": the sounds of a word with two readings, chosen by its neighbours. */
  reading(tok, i) {
    const w = tok[i], f = [], at = (k) => this.weight.get(k) || 0;
    let [first, second, score] = this.two.get(w);
    for (const [name, j] of [["a", i - 1], ["b", i - 2], ["c", i - 3], ["x", i + 1], ["y", i + 2], ["z", i + 3]]) {
      const v = j >= 0 && j < tok.length ? tok[j].replace(/^§/, "") : "^";
      f.push(name + v);
      if (v.length > 4 && "abxy".includes(name)) f.push(`${name}~${v.slice(-2)}`);
    }
    for (const k of f) score += at(`${w}:${k}`) + (w === "read" || w === "content" ? 0 : at(k));
    for (const v of new Set(tok)) score += at(`${w}:*${v}`);
    return score > 0 ? second : first;
  }

  /** For each token: does it continue the Vietnamese word before it ("học" -> "sinh")? Cheapest split into known words. */
  joined(tok) {
    const out = tok.map(() => false);
    for (let i = 0, j; i < tok.length; i = j + 1) {
      for (j = i; j < tok.length && !/^[,.?!]$/.test(tok[j]); ) j++;
      const best = [[0, 0]];
      for (let e = 1; e <= j - i; e++)
        for (let k = 1; k <= Math.min(4, e); k++) {
          const c = this.cost.get(tok.slice(i + e - k, i + e).join(" ")) ?? (k === 1 ? 40 : null);
          if (c !== null && (!best[e] || best[e - k][0] + c < best[e][0])) best[e] = [best[e - k][0] + c, k];
        }
      for (let e = j - i; e > 0; e -= best[e][1]) for (let k = 1; k < best[e][1]; k++) out[i + e - k] = true;
    }
    return out;
  }

  /** One sentence -> phonemes. */
  phonemize(text, english = this.isEnglish(text)) {
    const tok = (english ? normalizeEnglish : normalize)(text, this.caps, this.words).match(WORD) || [];
    const entry = tok.map((w) => this.entry(w)), join = english ? tok.map(() => false) : this.joined(tok);
    const compound = join.map((a, i) => a || !!join[i + 1]); // "máy in": not the English "in"
    // Words spelled alike in both languages ("a", "do", "can") are read as English next to an English word.
    const en = tok.map((w, i) => english || w[0] === "§" || w.includes("'") || (entry[i] ? EN_SOUND.test(entry[i][0]) || (/^[a-z]+$/.test(w) && !SYLLABLE.test(w)) : /^[a-z]{4,}$/.test(w)));
    for (const [from, step] of [[0, 1], [tok.length - 1, -1]])
      for (let i = from; i >= 0 && i < tok.length; i += step) if (!en[i] && !compound[i] && entry[i] && entry[i][1] && en[i - step]) en[i] = true;
    let out = "";
    tok.forEach((w, i) => {
      if (/^[,.?!]$/.test(w)) return void (out += w);
      const e = entry[i];
      const p = w[0] === "§" ? [...w.slice(1)].map((c) => EN_LETTER[c]).join(" ") : en[i] && this.two.has(w) ? this.reading(tok, i) : e ? (en[i] && e[1]) || e[0] : this.guess(plainLetters(w) === w || !english ? w : plainLetters(w));
      if (p) out += (out ? " " : "") + p;
    });
    return out;
  }
}

export async function loadG2P(url, ort = null, lettersUrl = null, providers = ["wasm"]) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`lexicon: HTTP ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  // Some hosts already unpack .gz files on the way
  const text = b[0] === 0x1f && b[1] === 0x8b ? await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(b);
  const m = ort && lettersUrl && (await fetch(lettersUrl));
  return new G2P(text, ort, m && m.ok ? await ort.InferenceSession.create(new Uint8Array(await m.arrayBuffer()), { executionProviders: providers }) : null);
}
