"""Produce the English demo and the Swiss language guides for both static hosts."""

from html import escape
from pathlib import Path
import re
from xml.etree import ElementTree as ET


ORIGIN = "https://annixe.pages.dev/"
LANGUAGES = {"en": "English", "de": "Deutsch", "fr": "Français", "it": "Italiano"}
SITEMAP = "http://www.sitemaps.org/schemas/sitemap/0.9"
XHTML = "http://www.w3.org/1999/xhtml"

COPY = {
    "de": {
        "title": "Mietverwaltung in der Schweiz · Annixe",
        "description": "Mietzinse, Leerstände und Zahlungen für ein Zürcher Mehrfamilienhaus prüfen. Annixe zeigt die Liquiditätsplanung in CHF und den Export für die Buchhaltung.",
        "skip": "Zum Inhalt", "languages": "Sprachen",
        "headline": ("Die Mieten", "im Blick."),
        "intro": "Annixe verbindet den Mieterspiegel mit Verträgen und Zahlungen. Ein Beispiel aus Zürich zeigt, was Sie bei Abweichungen prüfen können.",
        "demo": "Interaktive Demo auf Englisch",
        "caption": "Beispielhaus in Zürich · 5 vermietet, 1 frei, 1 ungeklärt",
        "labels": ("Frei", "Ungeklärt", "Vermietet"),
        "guide": "Vom Mietvertrag zur Buchung",
        "topics": [
            ("Mietzins prüfen", "Für A-02 stehen im Mieterspiegel CHF 1’960. Die Mietzinsanpassung nennt CHF 2’020. Prüfen Sie, ab wann die Anpassung gilt. Der offene Betrag von CHF 260 aus einer Teilzahlung ist ein eigener Fall."),
            ("Leerstand einplanen", "Die fünf vermieteten Wohnungen ergeben monatlich CHF 11’670. Wählen Sie im Zwölfmonatsplan, ab wann D-01 für CHF 3’450 vermietet wird. C-01 bleibt ausgeklammert, bis die Belegung geklärt ist."),
            ("Aufgaben testen", "Suchen Sie Wohnungen, bei denen der Depotnachweis fehlt. Prüfen Sie die Treffer, bevor Sie eine Aufgabe erstellen oder eine Anfrage an ein anderes System senden."),
            ("Buchungen vorbereiten", "Prüfen Sie die Konten vor der Übergabe. Für Banana Accounting erhalten Sie eine Textdatei zum Import, für bexio einzelne Anfragen zur Prüfung durch Ihr API-Team.")
        ],
        "licence": "Nur für nichtkommerzielle Zwecke. Die kommerzielle Nutzung erfordert eine separate schriftliche Lizenz.",
        "source": "Projekt auf GitHub"
    },
    "fr": {
        "title": "Gestion locative en Suisse · Annixe",
        "description": "Vérifiez les loyers et les paiements d’un immeuble à Zurich. Découvrez les prévisions de trésorerie en CHF et les exports comptables d’Annixe.",
        "skip": "Aller au contenu", "languages": "Langues",
        "headline": ("Les loyers,", "étage par étage."),
        "intro": "Annixe rapproche l’état locatif des baux et des paiements. Découvrez comment retrouver l’origine d’un écart dans un immeuble à Zurich.",
        "demo": "Essayer la démo en anglais",
        "caption": "Immeuble fictif à Zurich · 5 loués, 1 vacant, 1 à vérifier",
        "labels": ("Vacant", "À vérifier", "Loué"),
        "guide": "Du bail à la comptabilité",
        "topics": [
            ("Vérifier le loyer", "Pour A-02, l’état locatif indique 1’960 CHF et l’avis de modification du loyer 2’020 CHF. Vérifiez la date d’effet. Le solde de 260 CHF après un paiement partiel est une question distincte."),
            ("Prévoir la trésorerie", "Les cinq logements loués représentent 11’670 CHF par mois. Dans la prévision sur douze mois, choisissez quand D-01 sera loué pour 3’450 CHF. C-01 reste exclu tant que son occupation est incertaine."),
            ("Tester un suivi", "Repérez les dossiers sans justificatif de garantie de loyer. Vérifiez les logements concernés avant de créer une tâche ou de transmettre une demande à un autre système."),
            ("Préparer les écritures", "Vérifiez les comptes avant le transfert. Annixe prépare un fichier texte à importer dans Banana Accounting ou des requêtes à valider pour l’API de bexio.")
        ],
        "licence": "Usage non commercial uniquement. Toute utilisation commerciale nécessite une licence écrite distincte.",
        "source": "Projet sur GitHub"
    },
    "it": {
        "title": "Gestione degli affitti in Svizzera · Annixe",
        "description": "Controlla contratti e pagamenti di uno stabile a Zurigo. Scopri come Annixe calcola il flusso di cassa in CHF e prepara i dati per la contabilità.",
        "skip": "Vai al contenuto", "languages": "Lingue",
        "headline": ("Gli affitti,", "piano per piano."),
        "intro": "Annixe confronta l’elenco degli affitti con i contratti e i pagamenti. Scopri come chiarire una differenza in uno stabile di Zurigo.",
        "demo": "Prova la demo in inglese",
        "caption": "Stabile fittizio a Zurigo · 5 locati, 1 libero, 1 da verificare",
        "labels": ("Libero", "Da verificare", "Locato"),
        "guide": "Dal contratto alla contabilità",
        "topics": [
            ("Verifica della pigione", "Per A-02 l’elenco riporta CHF 1’960 e la notifica di modifica della pigione indica CHF 2’020. Controlla la data di decorrenza. Il saldo di CHF 260 dopo un pagamento parziale va verificato a parte."),
            ("Previsione di cassa", "I cinque appartamenti locati valgono CHF 11’670 al mese. Nella previsione a dodici mesi scegli da quando affittare D-01 per CHF 3’450. C-01 resta escluso finché la situazione non è chiara."),
            ("Prova di un flusso di lavoro", "Individua i fascicoli senza attestato di deposito della garanzia. Verifica quali appartamenti sono interessati prima di creare un’attività o inviare una richiesta a un altro sistema."),
            ("Preparazione delle registrazioni", "Verifica i conti prima del trasferimento. Annixe prepara un file di testo da importare in Banana Accounting oppure richieste da convalidare per l’API di bexio.")
        ],
        "licence": "Solo per uso non commerciale. L’uso commerciale richiede una licenza scritta separata.",
        "source": "Progetto su GitHub"
    },
}


def href(lang):
    return ORIGIN if lang == "en" else ORIGIN + lang + "/"


def alternates():
    return [(lang + "-CH", href(lang)) for lang in LANGUAGES] + [("x-default", ORIGIN)]


def metadata(lang, title, description, project):
    tags = [
        f'<link rel="canonical" href="{href(lang)}">',
        *[f'<link rel="alternate" hreflang="{code}" href="{url}">' for code, url in alternates()],
        '<meta property="og:type" content="website">',
        f'<meta property="og:locale" content="{lang}_CH">',
        f'<meta property="og:url" content="{href(lang)}">',
        f'<meta property="og:title" content="{escape(title)}">',
        f'<meta property="og:description" content="{escape(description)}">',
    ]
    if project:
        tags.append(f'<meta name="annixe-project" content="{project}">')
    return "\n  ".join(tags)


def elevation(labels):
    units = (("D-01", "3’450"), ("C-01", "2’680"), ("C-02", "2’840"), ("B-01", "2’420"),
             ("B-02", "2’350"), ("A-01", "2’100"), ("A-02", "1’960"))
    parts = []
    for i, (unit, amount) in enumerate(units):
        status = ("vacant", "unknown", "rented")[min(i, 2)]
        parts.append(f'<div class="apartment {status}"><span><strong class="code">{unit}</strong>'
                     f'<b>{labels[min(i, 2)]}</b><strong class="amount">CHF {amount}</strong></span></div>')
    return "".join(parts)


def page(lang, text, project):
    links = []
    for code, name in LANGUAGES.items():
        target = "../" if code == "en" else f"../{code}/"
        active = ' aria-current="page"' if code == lang else ""
        links.append(f'<a href="{target}" lang="{code}" hreflang="{code}-CH" aria-label="{name}"{active}>{code.upper()}</a>')
    topics = "".join(f"<div><h3>{escape(heading)}</h3><p>{escape(body)}</p></div>"
                     for heading, body in text["topics"])
    source = f'<a href="{project}">{text["source"]}</a>' if project else ""
    return f"""<!doctype html>
<html lang="{lang}-CH">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="{escape(text['description'])}">
  <meta name="theme-color" content="#ffffff">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'">
  <title>{escape(text['title'])}</title>
  {metadata(lang, text['title'], text['description'], project)}
  <link rel="icon" href="../mark.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../site.css">
</head>
<body class="guide">
  <a href="#example" class="skip">{text['skip']}</a>
  <header>
    <div class="wrap bar">
      <a class="logo" href="../"><img src="../mark.svg" width="36" height="36" alt="">Annixe</a>
      <nav aria-label="{text['languages']}" class="languages">{''.join(links)}</nav>
    </div>
  </header>
  <main id="example">
    <section class="hero">
      <div class="wrap spread">
        <div class="intro">
          <h1>{text['headline'][0]}<br><span>{text['headline'][1]}</span></h1>
          <p>{escape(text['intro'])}</p>
          <a class="primary" href="../#building">{text['demo']}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg></a>
        </div>
        <figure class="drawing">
          <div class="elevation"><div id="units">{elevation(text['labels'])}</div></div>
          <figcaption>{text['caption']}</figcaption>
        </figure>
      </div>
    </section>
    <section class="wrap topics">
      <h2>{text['guide']}</h2>
      {topics}
    </section>
  </main>
  <footer><div class="wrap foot"><div>{text['licence']}</div>{source}</div></footer>
</body>
</html>
"""


def publish_pages(target, repository):
    if repository and not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", repository):
        raise ValueError("Expected GITHUB_REPOSITORY in owner/repo format")
    project = "https://github.com/" + repository if repository.lower().endswith("/annixe") else ""
    index = Path(target) / "index.html"
    demo = index.read_text(encoding="utf-8")
    title = re.search("<title>([^<]+)</title>", demo).group(1)
    description = re.search(r'<meta name="description" content="([^"]+)">', demo).group(1)
    if demo.count("<!-- annixe-head -->") != 1:
        raise ValueError("Missing unique metadata slot")
    index.write_text(demo.replace("<!-- annixe-head -->", metadata("en", title, description, project)), encoding="utf-8")
    for lang, text in COPY.items():
        directory = target / lang
        directory.mkdir()
        (directory / "index.html").write_text(page(lang, text, project), encoding="utf-8")
    ET.register_namespace("", SITEMAP)
    ET.register_namespace("xhtml", XHTML)
    tree = ET.Element(f"{{{SITEMAP}}}urlset")
    for lang in LANGUAGES:
        node = ET.SubElement(tree, f"{{{SITEMAP}}}url")
        ET.SubElement(node, f"{{{SITEMAP}}}loc").text = href(lang)
        for code, alternate in alternates():
            ET.SubElement(node, f"{{{XHTML}}}link", rel="alternate", hreflang=code, href=alternate)
    ET.ElementTree(tree).write(target / "sitemap.xml", encoding="utf-8", xml_declaration=True)
    (target / "robots.txt").write_text(f"User-agent: *\nAllow: /\nSitemap: {ORIGIN}sitemap.xml\n", encoding="utf-8")
