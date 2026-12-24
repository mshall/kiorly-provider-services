#!/usr/bin/env python3
"""Synthetic benchmark corpus for document intelligence. NO real documents, names or numbers: every value is generated here from a seeded RNG.
Languages: ar en fr es. Kinds: MEDICAL_LICENCE, COMMERCIAL_REGISTRATION, NATIONAL_ID, OTHER (invoice). Conditions: clean, degraded, blurry."""
import json, os, random, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np, cv2
import arabic_reshaper
from bidi.algorithm import get_display

OUT = sys.argv[1] if len(sys.argv) > 1 else "corpus"
os.makedirs(OUT, exist_ok=True)
SUP = "/System/Library/Fonts/Supplemental/"
FONTS = {"latin": [SUP + "Arial.ttf", SUP + "Georgia.ttf", SUP + "Courier New.ttf"], "ar": [SUP + "Arial.ttf", SUP + "Arial Unicode.ttf", SUP + "Times New Roman.ttf"]}

NAMES = {
 "en": (["Daniel","Sophia","Marcus","Elena","Oliver","Priya"], ["Hartwell","Brennan","Calloway","Dunmore","Ashford","Whitlock"]),
 "fr": (["Hélène","Julien","Camille","Étienne","Margaux","Théo"], ["Delacroix","Montfort","Lefèvre","Beauchêne","Rivière","Castellan"]),
 "es": (["Alejandro","Lucía","Mateo","Valentina","Ignacio","Carmen"], ["Domínguez","Ibáñez","Quintana","Villanueva","Arroyo","Cañizares"]),
 "ar": (["ليلى","كريم","سلمى","طارق","هدى","ياسر"], ["الشرقاوي","منصور","الحداد","البنا","سليمان","عبد الرحيم"]),
}
BIZ = {"en": ["Northgate Care Clinic","Harbour Lab Services"], "fr": ["Clinique du Parc Bleu","Laboratoire Rive Droite"], "es": ["Clínica Santa Aurora","Laboratorio Costa Verde"], "ar": ["عيادة النور التخصصية","مختبر الأمل الطبي"]}
AUTH = {"en": "Ministry of Health (synthetic sample)", "fr": "Ministère de la Santé (échantillon synthétique)", "es": "Ministerio de Salud (muestra sintética)", "ar": "وزارة الصحة (عينة تجريبية)"}
TITLE = {
 "MEDICAL_LICENCE": {"en": "MEDICAL PRACTICE LICENCE", "fr": "LICENCE D'EXERCICE MÉDICAL", "es": "LICENCIA DE EJERCICIO MÉDICO", "ar": "ترخيص مزاولة المهنة الطبية"},
 "COMMERCIAL_REGISTRATION": {"en": "COMMERCIAL REGISTRATION CERTIFICATE", "fr": "CERTIFICAT D'IMMATRICULATION COMMERCIALE", "es": "CERTIFICADO DE REGISTRO MERCANTIL", "ar": "شهادة السجل التجاري"},
 "NATIONAL_ID": {"en": "NATIONAL IDENTITY CARD", "fr": "CARTE NATIONALE D'IDENTITÉ", "es": "DOCUMENTO NACIONAL DE IDENTIDAD", "ar": "بطاقة الرقم القومي"},
 "OTHER": {"en": "INVOICE", "fr": "FACTURE", "es": "FACTURA", "ar": "فاتورة"},
}
LABEL = {
 "full_name": {"en": "Full name", "fr": "Nom complet", "es": "Nombre completo", "ar": "الاسم الكامل"},
 "business_name": {"en": "Business name", "fr": "Raison sociale", "es": "Razón social", "ar": "اسم المنشأة"},
 "document_number": {"en": "Number", "fr": "Numéro", "es": "Número", "ar": "الرقم"},
 "issue_date": {"en": "Issue date", "fr": "Date de délivrance", "es": "Fecha de emisión", "ar": "تاريخ الإصدار"},
 "expiry_date": {"en": "Expiry date", "fr": "Date d'expiration", "es": "Fecha de vencimiento", "ar": "تاريخ الانتهاء"},
 "issuing_authority": {"en": "Issued by", "fr": "Délivré par", "es": "Emitido por", "ar": "جهة الإصدار"},
 "total": {"en": "Total due", "fr": "Total à payer", "es": "Total a pagar", "ar": "الإجمالي المستحق"},
}
FIELDS = {"MEDICAL_LICENCE": ["full_name","document_number","issue_date","expiry_date","issuing_authority"],
          "COMMERCIAL_REGISTRATION": ["business_name","document_number","issue_date","expiry_date","issuing_authority"],
          "NATIONAL_ID": ["full_name","document_number","issue_date","expiry_date"],
          "OTHER": ["business_name","document_number","issue_date","total"]}
INDIC = str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩")

def shape(text, lang):
    return get_display(arabic_reshaper.reshape(text)) if lang == "ar" else text

def make_values(kind, lang, rng):
    first, last = NAMES[lang]
    v = {}
    v["full_name"] = f"{rng.choice(first)} {rng.choice(last)}"
    v["business_name"] = rng.choice(BIZ[lang])
    prefix = {"MEDICAL_LICENCE": "ML", "COMMERCIAL_REGISTRATION": "CR", "NATIONAL_ID": "ID", "OTHER": "INV"}[kind]
    v["document_number"] = f"{prefix}-{rng.randint(100000, 999999)}" if kind != "NATIONAL_ID" else f"{rng.randint(10**13, 10**14-1)}"
    y = rng.randint(2019, 2024); m = rng.randint(1, 12); d = rng.randint(1, 28)
    v["issue_date"] = f"{y:04d}-{m:02d}-{d:02d}"
    v["expiry_date"] = f"{y+rng.randint(3,6):04d}-{m:02d}-{d:02d}"
    v["issuing_authority"] = AUTH[lang]
    v["total"] = f"{rng.randint(100,9999)}.{rng.randint(0,99):02d}"
    return v

def render(kind, lang, rng, variant):
    vals = make_values(kind, lang, rng)
    indic = lang == "ar" and variant % 2 == 1
    shown = {k: (x.translate(INDIC) if indic else x) for k, x in vals.items()}
    fpath = rng.choice(FONTS["ar" if lang == "ar" else "latin"])
    W, H = 1654, 1169
    img = Image.new("RGB", (W, H), (252, 251, 247)); dr = ImageDraw.Draw(img)
    dr.rectangle([30, 30, W-30, H-30], outline=(30, 30, 90), width=6)
    def font(sz, idx=0):
        try: return ImageFont.truetype(fpath, sz, index=idx)
        except Exception: return ImageFont.truetype(SUP + "Arial.ttf", sz)
    ft, fl, fv = font(54), font(34), font(40)
    rtl = lang == "ar"
    def put(text, y, f, anchor_side="center", fill=(15, 15, 15)):
        t = shape(text, lang); w = dr.textlength(t, font=f)
        x = (W - w) / 2 if anchor_side == "center" else (W - 110 - w if rtl else 110)
        dr.text((x, y), t, font=f, fill=fill)
    put(TITLE[kind][lang], 90, ft)
    y = 230
    for key in FIELDS[kind]:
        lab = LABEL[key][lang]; val = shown[key]
        if rtl:
            put(f"{lab}:", y, fl, "side", (60, 60, 60)); lw = dr.textlength(shape(f"{lab}:", lang), font=fl)
            t = shape(val, lang); dr.text((W - 110 - lw - 40 - dr.textlength(t, font=fv), y - 4), t, font=fv, fill=(10, 10, 10))
        else:
            dr.text((110, y), f"{lab}:", font=fl, fill=(60, 60, 60)); lw = dr.textlength(f"{lab}:", font=fl)
            dr.text((110 + lw + 40, y - 4), val, font=fv, fill=(10, 10, 10))
        y += 120
    # fake stamp/line decoration
    dr.ellipse([W-420, H-330, W-170, H-80], outline=(120, 20, 20), width=5)
    dr.line([140, H-140, 640, H-140], fill=(40, 40, 40), width=3)
    return img, vals, indic

def degrade(img, cond, rng):
    a = np.array(img)
    if cond == "clean": return img
    if cond == "degraded":
        h, w = a.shape[:2]; ang = rng.uniform(-2.2, 2.2)
        M = cv2.getRotationMatrix2D((w/2, h/2), ang, 1.0); a = cv2.warpAffine(a, M, (w, h), borderValue=(250, 250, 245))
        a = cv2.resize(a, (int(w*0.62), int(h*0.62)), interpolation=cv2.INTER_AREA)
        a = np.clip(a.astype(np.int16) + np.random.RandomState(rng.randint(0, 9999)).normal(0, 9, a.shape), 0, 255).astype(np.uint8)
        return Image.fromarray(a)
    if cond == "blurry":
        return img.filter(ImageFilter.GaussianBlur(7.5)).resize((int(img.width*0.5), int(img.height*0.5)))
    raise ValueError(cond)

truth = []
rng = random.Random(20261226)
n = 0
for lang in ["ar", "en", "fr", "es"]:
    for kind in ["MEDICAL_LICENCE", "COMMERCIAL_REGISTRATION", "NATIONAL_ID", "OTHER"]:
        for cond in ["clean", "degraded", "blurry"]:
            for variant in range(2):
                img, vals, indic = render(kind, lang, rng, variant)
                img = degrade(img, cond, rng)
                name = f"{lang}-{kind}-{cond}-{variant}.jpg"
                q = 35 if cond == "degraded" else 90
                img.save(os.path.join(OUT, name), quality=q)
                truth.append({"file": name, "lang": lang, "kind": kind, "condition": cond, "indic_digits": indic,
                              "fields": {k: vals[k] for k in FIELDS[kind]}, "synthetic": True})
                n += 1
json.dump(truth, open(os.path.join(OUT, "truth.json"), "w"), ensure_ascii=False, indent=1)
print("generated", n)
