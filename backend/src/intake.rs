use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Value, json};
use time::{Date, macros::format_description};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

pub struct Suggestion {
    pub category: String,
    pub unit: String,
    pub rent: String,
    pub date: String,
    pub reason: String,
}

pub fn pages(text: &str) -> Vec<String> {
    text.trim_start_matches('\u{feff}')
        .split('\x0c')
        .map(|page| page.trim().replace("\r\n", "\n").replace('\r', "\n"))
        .collect()
}

pub fn inspect(name: &str, bytes: &[u8]) -> Result<Suggestion, &'static str> {
    let (stem, ext) = name
        .rsplit_once('.')
        .ok_or("Choose a TXT or Markdown file.")?;
    if !matches!(ext.to_ascii_lowercase().as_str(), "txt" | "md")
        || name.chars().count() > 180
        || !stem.chars().any(char::is_alphanumeric)
        || name.starts_with(['.', ' '])
        || !stem
            .chars()
            .all(|c| c.is_alphanumeric() || " ._()-+'’,".contains(c))
    {
        return Err("Use a plain TXT or Markdown filename of up to 180 characters.");
    }
    if !(1..=1024 * 1024).contains(&bytes.len()) {
        return Err("Upload a non-empty file of at most 1 MiB.");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "Save the document as UTF-8 text.")?;
    if text
        .trim_start_matches('\u{feff}')
        .trim_start()
        .starts_with("%PDF-")
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t' | '\x0c'))
    {
        return Err("Only UTF-8 text documents are supported.");
    }
    for (i, page) in text.split('\x0c').enumerate() {
        if i >= 100 || !page.chars().any(char::is_alphanumeric) {
            return Err("Upload up to 100 pages with readable text on each page.");
        }
    }
    let body = pages(text).join("\n");
    let body = SPACING.replace_all(&body, " ");
    let (category, mut reason) = classify(&body, &stem.replace(['_', '-'], " "));
    let mut unit = Field::default();
    let mut rent = Field::default();
    let mut date = Field::default();
    for m in UNIT.captures_iter(&body) {
        let code = &m[1];
        let tail = &body[m.get(1).expect("unit code").end()..];
        if !tail.starts_with(['-', '/'])
            && !tail
                .strip_prefix('.')
                .is_some_and(|rest| rest.starts_with(char::is_alphanumeric))
        {
            unit.add(code.to_ascii_uppercase());
        }
    }
    for m in EXPIRY.captures_iter(&body) {
        let value = &m[1];
        if body[m.get(1).expect("expiry").end()..].starts_with('-') {
            continue;
        }
        let fmt = if value.contains('.') {
            format_description!("[day padding:none].[month padding:none].[year]")
        } else {
            format_description!("[year]-[month]-[day]")
        };
        if let Ok(parsed) = Date::parse(value, fmt)
            && !parsed.to_string().starts_with("0000")
        {
            date.add(parsed.to_string());
        }
    }
    for line in body.lines() {
        if !ANNUAL.is_match(line) {
            for m in RENT.captures_iter(line) {
                let found = m.get(0).expect("matched rent");
                if (m.name("prefix").is_some() || m.name("suffix").is_some())
                    && MONTHLY.is_match(found.as_str())
                    && !AMBIGUOUS.is_match(&line[found.end()..])
                    && let Some(value) =
                        francs(&m["amount"], m.name("fraction").map(|f| f.as_str()))
                {
                    rent.add(value);
                }
            }
        }
    }
    Ok(Suggestion {
        category,
        unit: unit.finish("unit", &mut reason),
        rent: rent.finish("rent", &mut reason),
        date: date.finish("date", &mut reason),
        reason,
    })
}

#[derive(Default)]
struct Field {
    value: Option<String>,
    conflict: bool,
}

impl Field {
    fn add(&mut self, value: String) {
        match &self.value {
            None => self.value = Some(value),
            Some(previous) => self.conflict |= previous != &value,
        }
    }

    fn finish(self, field: &str, reason: &mut String) -> String {
        if self.conflict {
            reason.push_str(&format!(" Check conflicting {field} values."));
            String::new()
        } else {
            self.value.unwrap_or_default()
        }
    }
}

fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("valid Housefile pattern")
}

static SPACING: LazyLock<Regex> = LazyLock::new(|| pattern(r"[^\S\n]+"));
static UNIT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"(?i)\b(?:unit|apartment|flat|wohnung|mietobjekt|einheit|appartement|logement|unité)\b",
        r" *(?:nr\.?|no\.?|n°|number|#)? *[:#]? *",
        r"((?:[a-z]{1,4}[-.]?)?[0-9]{1,6}(?:[-.]?[a-z0-9]{1,5})?)\b",
    ))
});
static EXPIRY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"(?i)\b(?:expires?(?: on)?|expiration date|expiry(?: date)?|valid (?:until|through)|deadline|due date|",
        r"gültig bis|ablaufdatum|ablauf|fällig(?: am)?|frist(?: bis)?|vertragsende|",
        r"(?:date d[’'])?échéance|valable jusqu[’']au|expire le|date limite)",
        r" *[:\-]? *([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4})\b",
    ))
});
static ANNUAL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)\b(?:annual(?:ly)?|yearly|per year|jährlich|pro jahr|annuel|par an)\b")
});
const MONTH: &str = r"(?:monthly|per month|/ *month|monatlich(?:e[rn]?)?|(?:pro|im|je|/) *monat|mensuel|par mois|/ *mois)";
const NET: &str = r"(?:net rent|netto(?:mietzins|miete)|loyer net)";
static MONTHLY: LazyLock<Regex> = LazyLock::new(|| pattern(&format!("(?i){MONTH}")));
static RENT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(&format!(
        r"(?i)\b(?:{MONTH} {NET}|{NET}(?: *\(?{MONTH})?|net monthly rent)\b *\)? *[:=]? *(?P<prefix>CHF|Fr\.)? *(?P<amount>[0-9]{{1,3}}(?:['’ .,][0-9]{{3}}){{1,2}}|[0-9]{{1,8}})(?P<fraction>[.,](?:[0-9]{{2}}|[-–—]))?(?: *(?P<suffix>CHF|Fr\.))?(?: *{MONTH}\b)?"
    ))
});
static AMBIGUOUS: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^ *(?:[-–—/+’']|[.,]?\d|to\b|bis\b|à\b|or\b|oder\b|ou\b)"));

fn francs(amount: &str, fraction: Option<&str>) -> Option<String> {
    let whole: String = amount.chars().filter(char::is_ascii_digit).collect();
    if whole.len() > 8 {
        return None;
    }
    let cents = fraction
        .and_then(|f| f[1..].parse::<u8>().ok())
        .unwrap_or(0);
    Some(format!("{}.{cents:02}", whole.parse::<u32>().ok()?))
}

static CATEGORIES: LazyLock<Vec<(&str, Regex)>> = LazyLock::new(|| {
    vec![
        (
            "Rent adjustment",
            pattern(
                r"(?i)\b(?:rent (?:adjustment|increase|reduction|change)|miet(?:zins)?(?:anpassung|erhöhung|senkung|änderung)|(?:modification|hausse|augmentation|baisse|adaptation) (?:du |de )?loyer)\b",
            ),
        ),
        (
            "Deposit",
            pattern(
                r"(?i)\b(?:(?:security |rental |rent )?deposit|miet(?:zins)?(?:depot|kaution|garantie)|kaution|garantie de loyer|dépôt de garantie)\b",
            ),
        ),
        (
            "Insurance",
            pattern(
                r"(?i)\b(?:insurance|(?:gebäude|haftpflicht|hausrat)?versicherung(?:spolice)?|versicherungsschein|assurance)\b",
            ),
        ),
        (
            "Mortgage",
            pattern(
                r"(?i)\b(?:mortgage|hypothek(?:arvertrag|ardarlehen)?|hypoth(?:èque|écaire))\b",
            ),
        ),
        ("Invoice", pattern(r"(?i)\b(?:invoice|rechnung|facture)\b")),
        (
            "Maintenance",
            pattern(
                r"(?i)\b(?:maintenance|repair order|servicevertrag|wartung(?:svertrag)?|reparatur|entretien)\b",
            ),
        ),
        (
            "Handover",
            pattern(
                r"(?i)\b(?:handover|(?:wohnungs|objekt)?übergabe(?:protokoll)?|abnahmeprotokoll|état des lieux|remise des clés)\b",
            ),
        ),
        (
            "Lease",
            pattern(
                r"(?i)\b(?:lease(?: agreement)?|tenancy agreement|rental agreement|mietvertrag|bail(?: à loyer)?|contrat de location)\b",
            ),
        ),
    ]
});

fn classify(body: &str, filename: &str) -> (String, String) {
    for (source, text) in [("text", body), ("filename", filename)] {
        if let Some((label, found)) = CATEGORIES
            .iter()
            .filter_map(|(label, re)| re.find(text).map(|m| (*label, m)))
            .min_by_key(|(_, m)| m.start())
        {
            return (
                label.to_owned(),
                format!("Found “{}” in the {source}.", found.as_str()),
            );
        }
    }
    ("Other".into(), "Check the document category.".into())
}

static STOP: LazyLock<HashSet<String>> = LazyLock::new(|| {
    words(
        "
a an the of to is do does what why how who where which when can could i for or
and there will this that it are at by if my we on in from as be much has have
der die das und oder ein eine mit an von im am den dem des zu zur ist sind hat
wie wo was wer wann welches welche welcher für auf bei ich muss kann wird hoch
la le les du des un une ce ces en pour est sont quel quels quelle quand
combien aux au et ou qui que qu se sur dans il y a
di della delle dei il lo la gli le un e che quale quando come quanto per nel
",
    )
});

const CONCEPTS: [&str; 51] = [
    "lease leases tenancy mietvertrag mietverträge mietverhältnis bail baux locazione affitto",
    "rent rents rental mietzins nettomietzins bruttomietzins miete nettomiete bruttomiete loyer loyers canone pigione",
    "tenant tenants mieter mieterin mieterschaft locataire locataires inquilino conduttore",
    "owner landlord ownership eigentümer vermieter eigentümerin bailleur propriétaire proprietario locatore",
    "deposit deposits deposito depositi kaution mietkaution mietzinskaution mietzinsdepot mietdepot sicherheitsleistung dépôt caution cauzione",
    "notice kündigungsfrist kuendigungsfrist kündigungsfristen kündigungstermin préavis disdetta preavviso",
    "terminate terminates termination cancellation cancel kündigung kuendigung kündigen kündbar kündigungsfrist résilier résiliation disdire disdetta",
    "renewal renew extension verlängern verlängerung vertragsverlängerung renouvellement prolongation rinnovo proroga",
    "expires expiry expiration end ending ends ablauf ablaufdatum vertragsende laufzeit mietende endet échéance expire fin scadenza termine",
    "deadline due deadlines payable until fällig fälligkeit frist zahlungsfrist zahlbar bis échéance délai avant scadenza entro",
    "date dated dates datum daten termin termine date data",
    "start starts beginning commencement beginn mietbeginn vertragsbeginn ab début entrée inizio decorrenza",
    "monthly month months monat monate monaten monatlich monatliche monatlicher monatsmiete mensuel mensuelle mois mese mensile mesi",
    "annual yearly year years jährlich jahr jahre jahresmiete annuel annuelle ans année anno annuale anni",
    "index indexation inflation adjustment increase reduction teuerung anpassung mietzinsanpassung mietzinsänderung mietzinserhöhung mietzinssenkung indexierung landesindex indice adaptation hausse baisse adeguamento",
    "rate interest mortgage loan hypothek hypothekarvertrag hypothekarzinssatz zinssatz zins referenzzinssatz hypothèque taux prêt mutuo ipoteca tasso",
    "policy insurance insurer insured versicherung police versicherungspolice gebäudeversicherung gebäudeversicherungspolice versicherer assurance polizza assicurazione",
    "premium premiums prämie versicherungsprämie prime primes premio",
    "coverage cover covered insured deckung deckungssumme versicherungssumme couverture couvert copertura massimale",
    "deductible excess selbstbehalt franchise franchigia",
    "damage claim loss schaden schäden schadenfall sinistre dégâts danno danni",
    "invoice invoices bill bills rechnung rechnungen lieferantenrechnung facture factures fattura fatture",
    "total amount price cost costs sum betrag kosten preis summe rechnungsbetrag montant coût prix costo prezzo importo totale",
    "paid pay payment payments zahlung bezahlt zahlungen zahlbar paiement payé payer pagato pagamento",
    "fees charges utilities nebenkosten betriebskosten nebenkostenabrechnung charges frais spese accessorie",
    "tax taxes vat steuern steuer mwst mehrwertsteuer impôt tva imposta iva",
    "budget reserve budget fonds rücklagen erneuerungsfonds réserve riserva preventivo",
    "maintenance service servicing wartung hauswartung gebäudeunterhalt unterhalt servicevertrag wartungsvertrag entretien révision manutenzione",
    "repairs repair replacement reparatur reparaturen ersatz instandsetzung réparation remplacement riparazione sostituzione",
    "inspection inspections audit safety prüfung kontrolle inspektion sicherheitsnachweis contrôle sécurité ispezione controllo",
    "heating heat boiler heizung heizkessel heizkosten wärmepumpe chauffage chaudière riscaldamento caldaia",
    "electricity electric energy efficiency strom energie energieausweis geak électricité énergie elettricità energia",
    "lift elevator lifts elevators aufzug aufzüge aufzuganlage ascenseur ascensore",
    "fire smoke alarm brandschutz feuermelder brandmeldeanlage incendie incendio antincendio",
    "water leak plumbing wasser wasserschaden sanitär eau fuite acqua perdita",
    "roof façade facade dach fassade toiture toit tetto facciata",
    "warranty guarantee warranties garantie gewährleistung garantiedauer garanzia",
    "contract agreement agreements vertrag verträge vertragsnummer contrat contrats contratto",
    "supplier vendor contractor lieferant firma unternehmer fournisseur prestataire azienda fornitore",
    "handover protocol abnahme übergabe übergabeprotokoll abnahmeprotokoll remise réception consegna verbale",
    "plans drawings floorplan grundriss grundrisse bauplan plan plans pianta planimetria",
    "permit permission licence bewilligung baubewilligung permis autorisation permesso autorizzazione",
    "parcel title deed registry land grundstück kataster parzelle grundbuch grundbuchauszug registre foncier parcelle fondo catasto",
    "valuation value appraisal wert bewertung verkehrswert schätzung valeur évaluation stima valore",
    "purchase sale acquisition purchaseprice kauf kaufvertrag kaufpreis verkauf achat vente acquisto vendita",
    "area size surface fläche wohnfläche nutzfläche mietfläche superficie metratura",
    "unit apartment flat units wohnung wohnungen einheit objekt mietobjekt appartement logement unité appartamento unità",
    "parking garage carpark parkplatz einstellplatz stationnement posto parcheggio",
    "vacancy vacant leerstand leerstehend vacance sfitto",
    "occupied vermietet loué occupato",
    "minutes meeting protocol protokoll versammlung eigentümerversammlung assemblée réunion assemblea verbale",
];

static AXES: LazyLock<HashMap<String, u64>> = LazyLock::new(|| {
    let mut axes = HashMap::new();
    for (i, terms) in CONCEPTS.iter().enumerate() {
        for word in words(terms) {
            *axes.entry(word).or_default() |= 1 << i;
        }
    }
    axes
});

static WORD: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"\b[a-z]{1,4}[-./][0-9]{1,6}\b|\b[0-9]{1,3}(?:[’' ,][0-9]{3})+\b|[\pL\pN]+")
});

fn words(text: &str) -> HashSet<String> {
    let plain: String = text
        .to_lowercase()
        .replace('_', " ")
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .collect();
    WORD.find_iter(&plain)
        .map(|m| m.as_str().replace(['’', '\'', ' ', ','], ""))
        .collect()
}

fn axes(words: &HashSet<String>) -> u64 {
    words
        .iter()
        .filter_map(|word| AXES.get(word))
        .fold(0, |mask, word| mask | word)
}

#[derive(Default)]
struct Hit {
    score: f64,
    id: i64,
    page: usize,
    part: usize,
    name: String,
    text: String,
}

pub struct Search {
    terms: HashSet<String>,
    codes: HashSet<String>,
    concepts: u64,
    best: Vec<Hit>,
}

impl Search {
    pub fn new(query: &str) -> Self {
        let tokens = words(query);
        let (codes, terms): (HashSet<_>, HashSet<_>) = tokens
            .into_iter()
            .filter(|word| !STOP.contains(word))
            .partition(|word| word.contains(['-', '.', '/']));
        Self {
            concepts: axes(&terms),
            codes,
            terms,
            best: Vec::new(),
        }
    }

    pub fn add(&mut self, id: i64, name: &str, unit: &str, category: &str, text: &str) {
        if self.terms.is_empty() && self.codes.is_empty() {
            return;
        }
        let metadata = words(&format!("{name} {unit} {category}"));
        let title = self.terms.intersection(&metadata).count() as f64;
        let code_in_title = !self.codes.is_disjoint(&metadata);
        for (index, page) in text
            .trim_start_matches('\u{feff}')
            .split('\x0c')
            .enumerate()
        {
            let mut rest = page.trim();
            let mut part = 0;
            while !rest.is_empty() {
                let (excerpt, next) = excerpt(rest);
                let content = words(excerpt);
                // A unit code narrows the search. A topical query must also match the requested subject.
                if self.codes.is_empty() || code_in_title || !self.codes.is_disjoint(&content) {
                    let score = self.score(title, &content);
                    if score > 0.0 {
                        let at = self.best.partition_point(|hit| {
                            hit.score > score
                                || (hit.score == score
                                    && (hit.id, hit.page, hit.part) <= (id, index + 1, part))
                        });
                        if at < 6 {
                            self.best.insert(
                                at,
                                Hit {
                                    score,
                                    id,
                                    page: index + 1,
                                    part,
                                    name: name.to_owned(),
                                    text: excerpt.to_owned(),
                                },
                            );
                            self.best.truncate(6);
                        }
                    }
                }
                rest = next;
                part += 1;
            }
        }
    }

    fn score(&self, title: f64, content: &HashSet<String>) -> f64 {
        if self.terms.is_empty() {
            return 1.0;
        }
        let exact = self.terms.intersection(content).count() as f64;
        let other = axes(content);
        let norm = (self.concepts.count_ones() * other.count_ones()).max(1) as f64;
        let similarity = (self.concepts & other).count_ones() as f64 / norm.sqrt();
        (0.48 * exact + 0.14 * title) / self.terms.len() as f64 + 0.38 * similarity
    }

    pub fn hits(self) -> Vec<Value> {
        self.best
            .into_iter()
            .map(|hit| {
                json!({
                    "doc_id": hit.id, "name": hit.name, "page": hit.page, "text": hit.text,
                    "score": (hit.score * 10_000.0).round() / 10_000.0,
                })
            })
            .collect()
    }
}

fn excerpt(page: &str) -> (&str, &str) {
    let Some((hard, _)) = page.char_indices().nth(900) else {
        return (page, "");
    };
    let end = page[..hard]
        .char_indices()
        .rev()
        .take(200)
        .find(|(_, c)| c.is_whitespace())
        .map_or(hard, |(i, _)| i);
    let start = page[..end]
        .char_indices()
        .rev()
        .take(120)
        .filter(|(_, c)| c.is_whitespace())
        .last()
        .map_or(end, |(i, _)| i);
    (page[..end].trim_end(), page[start..].trim_start())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspect_examples() {
        let deposit = inspect(
            "B-01-deposit.txt",
            include_bytes!("../../samples/B-01-deposit.txt"),
        )
        .unwrap();
        assert_eq!(deposit.category, "Deposit");
        assert_eq!(deposit.unit, "B-01");
        assert!(deposit.rent.is_empty());

        let adjustment = inspect(
            "C-02-adjustment.txt",
            include_bytes!("../../samples/C-02-adjustment.txt"),
        )
        .unwrap();
        assert_eq!(adjustment.category, "Rent adjustment");
        assert_eq!(adjustment.unit, "C-02");
        assert_eq!(adjustment.rent, "2840.00");
        assert!(adjustment.date.is_empty());
    }

    #[test]
    fn only_explicit_monthly_net_chf_rent_and_valid_deadlines() {
        for (text, unit, rent, date) in [
            (
                "Lease agreement\nUnit A-01.\nMonthly net rent CHF 1'950.00\nExpires on 2028-02-29",
                "A-01",
                "1950.00",
                "2028-02-29",
            ),
            (
                "Mietvertrag\nWohnung Nr. B-27\nNettomietzins pro Monat CHF 2’025.–\nGültig bis 30.7.2027",
                "B-27",
                "2025.00",
                "2027-07-30",
            ),
            (
                "Bail à loyer\nAppartement n° C-11\nLoyer net mensuel : 1 932,50 CHF\nÉchéance : 30.07.2027",
                "C-11",
                "1932.50",
                "2027-07-30",
            ),
        ] {
            let record = inspect("test.TXT", text.as_bytes()).unwrap();
            assert_eq!(record.category, "Lease");
            assert_eq!(record.unit, unit);
            assert_eq!(record.rent, rent);
            assert_eq!(record.date, date);
        }
        for text in [
            "Unit\x0cA-01\x0cExpiry\x0c2027-04-30",
            "Monthly net rent EUR 2,300",
            "Nettomietzins CHF 12000 pro Jahr",
            "Net monthly rent CHF 1000–1200",
            "Net monthly rent 2000",
            "Expiry 2027-02-29",
            "Monthly net rent CHF 1999.9",
            "Net rent CHF 2000",
            "Monthly net rent CHF 2100 or CHF 1999",
        ] {
            let record = inspect("A-01-lease.md", text.as_bytes()).unwrap();
            assert!(
                record.rent.is_empty() && record.date.is_empty() && record.unit.is_empty(),
                "{text}"
            );
        }
    }

    #[test]
    fn conflicts_stay_blank() {
        let a = "Unit A-02\nNet monthly rent CHF 1,950.00\nDeadline 2027-06-01";
        let b = "Unit B-01\nNet monthly rent CHF 1920\nExpires 2027-06-02";
        let duplicate = inspect("test.txt", format!("{a}\x0c{a}").as_bytes()).unwrap();
        assert_eq!(duplicate.rent, "1950.00");
        let record = inspect("test.txt", format!("{a}\x0c{b}").as_bytes()).unwrap();
        assert!(record.unit.is_empty() && record.rent.is_empty() && record.date.is_empty());
        assert!(record.reason.contains("conflicting"));
    }

    #[test]
    fn reject_unsafe_or_unreadable_files() {
        for name in [
            "x.pdf",
            "x.txt.exe",
            "../file.txt",
            "a\\b.md",
            "a\n.md",
            ".txt",
            ".hidden.md",
            "a\u{202e}.txt",
        ] {
            assert!(inspect(name, b"abc").is_err(), "{name}");
        }
        for data in [
            b"" as &[u8],
            b"abc\0",
            b"\xff",
            b"abc\x0c\x0cfoo",
            b"%PDF-1.4",
        ] {
            assert!(inspect("test.md", data).is_err());
        }
        assert!(inspect("test.md", &vec![b'x'; 1024 * 1024 + 1]).is_err());
        assert!(inspect("test.md", ["abc"; 101].join("\x0c").as_bytes()).is_err());
        assert_eq!(
            pages("\u{feff}Zürich\r\nBail\x0cFribourg"),
            ["Zürich\nBail", "Fribourg"]
        );
    }

    #[test]
    fn multilingual_queries_retain_page_numbers() {
        let body = "Mietvertrag mit Nettomietzins von CHF 2’400.\x0cDie Kündigungsfrist beträgt drei Monate.";
        for (query, page) in [
            ("rent", 1),
            ("loyer", 1),
            ("2400", 1),
            ("notice period", 2),
            ("préavis", 2),
            ("disdetta", 2),
        ] {
            let mut search = Search::new(query);
            search.add(1, "file.txt", "", "Other", body);
            let hits = search.hits();
            assert_eq!(hits.len(), 1, "{query}");
            assert_eq!(hits[0]["page"], page);
            assert_eq!(hits[0]["text"], pages(body)[page - 1]);
        }
        for query in ["in the", "quartz", ""] {
            let mut search = Search::new(query);
            search.add(1, "file.txt", "", "Other", body);
            assert!(search.hits().is_empty());
        }
    }

    #[test]
    fn match_the_unit_and_the_subject() {
        for (query, ids) in [
            ("A-01 rent", vec![2]),
            ("A-01 Kaution", vec![3]),
            ("C-01 rent", vec![]),
            ("A-01", vec![2, 3]),
        ] {
            let mut search = Search::new(query);
            search.add(1, "file.txt", "B-01", "Other", "Rent CHF 1900.");
            search.add(2, "file.txt", "A-01", "Other", "Rent CHF 2100.");
            search.add(3, "file.txt", "A-01", "Other", "Security deposit for A-01");
            assert_eq!(
                search
                    .hits()
                    .iter()
                    .map(|h| h["doc_id"].as_i64().unwrap())
                    .collect::<Vec<_>>(),
                ids
            );
        }
    }

    #[test]
    fn best_six_stay_bounded_and_in_order() {
        let body = format!("{} zebra", "ä".repeat(2700));
        let mut search = Search::new("zebra");
        for id in (1..=50).rev() {
            search.add(id, "file.txt", "", "Other", &body);
        }
        let hits = search.hits();
        assert_eq!(hits.len(), 6);
        for (i, hit) in hits.iter().enumerate() {
            assert_eq!(hit["doc_id"], i + 1);
            let passage = hit["text"].as_str().unwrap();
            assert!(passage.contains("zebra"));
            assert!(passage.chars().count() <= 900);
        }
    }
}
