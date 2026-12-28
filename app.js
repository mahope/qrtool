// ===========================================
// i18n — Language detection & translations
// ===========================================

const LANG = document.documentElement.lang || 'da';
const T = {
    da: {
        // Templates
        'tpl.loaded': 'Skabelonen "{name}" er valgt. Skriv dit eget indhold.',
        'tpl.restaurant': 'Se vores menu',
        'tpl.wifi': 'Forbind til WiFi',
        'tpl.vcard': 'Scan for kontaktinfo',
        'tpl.event': 'Tilføj til kalender',
        'tpl.social': 'Følg os',
        'tpl.feedback': 'Giv os feedback',
        'tpl.restaurantUrl': 'https://dinrestaurant.dk/menu',
        'tpl.socialUrl': 'https://instagram.com/ditbrugernavn',
        'tpl.feedbackUrl': 'https://forms.gle/dit-formular-link',

        // The line under the code
        'state.example': 'Eksempel: åbner qrtool.dk',
        'state.notReady': 'Koden mangler noget',
        'state.ready': 'Klar til brug',
        'state.readyHint': 'Test den med din telefon, før du trykker den',
        'state.printHint': '{size} × {size} cm på tryk, kan scannes på ca. {distance} cm afstand',
        'state.tooLong': 'Der er for meget indhold til én kode',
        'state.tooLongHint': 'Brug færre tegn, eller vælg lavere fejlkorrektion',
        'hint.text': 'Skriv et link, så tegnes din egen kode her',
        'hint.wifi': 'Skriv netværkets navn, så tegnes din egen kode her',
        'hint.vcard': 'Skriv et navn, så tegnes din egen kode her',
        'hint.email': 'Skriv en e-mailadresse, så tegnes din egen kode her',
        'hint.sms': 'Skriv et telefonnummer, så tegnes din egen kode her',
        'hint.calendar': 'Skriv, hvad der sker og hvornår, så tegnes din egen kode her',
        'hint.geo': 'Skriv koordinaterne, så tegnes din egen kode her',
        'hint.payment': 'Skriv, hvem der skal have pengene, så tegnes din egen kode her',
        'hint.social': 'Skriv dit brugernavn, så tegnes din egen kode her',
        'hint.app': 'Skriv et app-ID eller et link, så tegnes din egen kode her',
        'hint.phone': 'Skriv et telefonnummer, så tegnes din egen kode her',
        'hint.review': 'Skriv et Place-ID eller et link, så tegnes din egen kode her',
        'btn.download': 'Hent {format}',
        'format.png': 'PNG',
        'format.svg': 'SVG',
        'format.pdf': 'PDF',
        'format.jpg': 'JPG',
        'format.webp': 'WebP',
        'aria.example': 'Eksempel på en QR-kode, der åbner qrtool.dk',
        'aria.enlarge': 'Din QR-kode. Type: {type}. Vis den stort',

        // Error correction hints
        'ec.L': 'Lav (ca. 7 %): til skærme og rene overflader',
        'ec.M': 'Medium (ca. 15 %): passer til det meste',
        'ec.Q': 'Høj (ca. 25 %): til tryk og overflader med lidt slid',
        'ec.H': 'Meget høj (ca. 30 %): til logo og udendørs brug',

        // Compare style labels
        'style.square': 'Firkanter',
        'style.rounded': 'Afrundet',
        'style.dots': 'Prikker',

        // Validation errors
        'err.textRequired': 'Skriv et link eller en tekst.',
        'err.templateLink': 'Skriv dit eget link i stedet for eksemplet.',
        'err.endBeforeStart': 'Sluttidspunktet ligger før starten.',
        'err.ssidRequired': 'Skriv netværkets navn.',
        'err.nameRequired': 'Skriv et navn.',
        'err.invalidEmail': 'E-mailadressen ser forkert ud, fx navn@firma.dk.',
        'err.urlHttps': 'Linket skal starte med https://',
        'err.emailRequired': 'Skriv en e-mailadresse.',
        'err.eventNameRequired': 'Skriv, hvad der sker.',
        'err.startDateRequired': 'Vælg, hvornår det starter.',
        'err.latRequired': 'Skriv breddegraden.',
        'err.latRange': 'Breddegrad skal være mellem -90 og 90.',
        'err.lngRequired': 'Skriv længdegraden.',
        'err.lngRange': 'Længdegrad skal være mellem -180 og 180.',
        'err.usernameRequired': 'Skriv et brugernavn.',
        'err.paypalRequired': 'Skriv dit brugernavn på PayPal.me.',
        'err.mobilepayRequired': 'Skriv virksomhedens MobilePay-nummer.',
        'err.mobilepayInvalid': 'Skriv et MobilePay-nummer på 5 eller 6 cifre. Private mobilnumre virker ikke her.',
        'err.amountInvalid': 'Skriv et beløb over 0 som 99,50 uden punktum ved tusinder, eller lad feltet stå tomt.',
        'err.appRequired': 'Skriv et app-ID eller et link.',
        'err.appInvalid': 'Skriv et app-ID (fx id123456789) eller et link, der starter med https://',
        'err.phoneRequired': 'Skriv et telefonnummer.',
        'err.phoneInvalid': 'Skriv et telefonnummer med mindst seks cifre (fx +45 12 34 56 78).',
        'err.whatsappInvalid': 'WhatsApp bruger et telefonnummer. Skriv cifrene (fx 4512345678).',
        'err.reviewRequired': 'Skriv et Place-ID eller et link.',
        'err.reviewInvalid': 'Skriv et Place-ID, der begynder med ChIJ (fx ChIJN1t_tDeuEmsRUsoyG83frY4), eller indsæt et helt link.',

        // Toast messages
        'toast.downloaded': 'Koden er hentet.',
        'toast.printDownloaded': 'Koden er hentet i {mm} mm (300 dpi).',
        'print.at': 'ved',
        'print.warn': 'Ved {mm} mm får hvert modul kun {dots} printerpunkter (300 dpi), og det kan gøre koden svær at scanne. Koden har version {version} med {modules} × {rows} moduler. Brug mindst {min} mm, eller kortere indhold, som giver en mindre kode.',
        'print.strong': 'Koden bliver sandsynligvis ikke læsbar: ved {mm} mm får hvert modul kun {dots} printerpunkter (300 dpi). Koden har version {version} med {modules} × {rows} moduler. Brug mindst {min} mm, eller kortere indhold, som giver en mindre kode.',
        'print.batchWarn': 'Den længste linje ({chars} tegn) giver version {version} med {modules} × {rows} moduler, og ved {mm} mm får hvert modul kun {dots} printerpunkter (300 dpi). Det kan gøre koden svær at scanne. Brug mindst {min} mm, eller kortere linjer.',
        'print.batchStrong': 'Den længste linje ({chars} tegn) bliver sandsynligvis ikke læsbar: version {version} med {modules} × {rows} moduler giver kun {dots} printerpunkter pr. modul ved {mm} mm (300 dpi). Brug mindst {min} mm, eller kortere linjer.',
        'toast.copied': 'Koden er kopieret.',
        'toast.shared': 'Koden er delt.',
        'toast.downloadError': 'Filen kunne ikke laves: ',
        'toast.copyError': 'Koden kunne ikke kopieres. Hent den som PNG i stedet.',
        'toast.copyUnsupported': 'Din browser kan ikke kopiere billeder. Hent koden som PNG i stedet.',
        'toast.blobError': 'Billedet kunne ikke laves. Prøv en mindre størrelse.',
        'toast.shareUnsupported': 'Din browser kan ikke dele. Prøv at kopiere i stedet.',
        'toast.shareImageUnsupported': 'Din browser kan ikke dele billeder. Prøv at kopiere i stedet.',
        'toast.shareError': 'Koden kunne ikke deles.',
        'toast.webpUnsupported': 'Din browser kan ikke lave WebP. Vælg et andet format.',
        'toast.logoEcBoosted': 'Fejlkorrektionen er sat til meget høj, så koden kan læses med logoet.',
        'toast.logoLoadError': 'Billedet kunne ikke åbnes.',

        // Batch
        'batch.enterText': 'Skriv mindst én linje.',
        'batch.max100': 'Højst 100 koder ad gangen.',
        'batch.jszipMissing': 'ZIP-værktøjet kunne ikke hentes. Tjek forbindelsen og prøv igen.',
        'batch.generating': 'Laver koderne …',
        'batch.loadingZip': 'Henter ZIP-værktøjet …',
        'batch.downloaded': '{n} koder er hentet som ZIP.',
        'batch.error': 'Koderne kunne ikke laves: ',
        'batch.preview': '{n} koder vises nedenfor.',
        'batch.sheetDownloaded': 'A4-ark med {n} koder er hentet. Antal sider: {pages}.',

        // CSV
        'csv.empty': 'CSV-filen er tom.',
        'csv.noData': 'Ingen data fundet i CSV-filen.',
        'csv.imported': '{n} linjer hentet fra filen.',
        'csv.fromColumn': 'Fra kolonne {col} af {cols}.',
        'csv.truncated': 'Kun de første {max} er med.',

        // History
        'history.empty': 'Der er ingen gemte koder.',
        'history.noResults': 'Ingen koder passer til søgningen.',
        'history.confirmClear': 'Vil du slette hele historikken?',
        'history.addedFav': 'Tilføjet til favoritter',
        'history.removedFav': 'Fjernet fra favoritter',
        'history.rename': 'Giv QR-koden et navn:',

        // Type labels
        'type.text': 'Link',
        'type.wifi': 'WiFi',
        'type.vcard': 'Visitkort',
        'type.email': 'E-mail',
        'type.sms': 'SMS',
        'type.calendar': 'Kalender',
        'type.geo': 'Sted',
        'type.payment': 'Betaling',
        'type.social': 'Sociale medier',
        'type.app': 'App',
        'type.phone': 'Opkald',
        'type.review': 'Anmeldelse',

        // Aria / Announcements
        'aria.qrGenerated': 'Din egen kode er tegnet. Type: {type}.',
        'aria.removeFav': 'Fjern fra favoritter',
        'aria.addFav': 'Tilføj til favoritter',
        'aria.rename': 'Giv denne QR-kode et navn',
        'aria.reload': 'Genindlæs denne QR-kode',
        'aria.delete': 'Slet denne QR-kode fra historik',
        'aria.removeFavTitle': 'Fjern favorit',
        'aria.addFavTitle': 'Tilføj favorit',
        'aria.renameTitle': 'Omdøb',
        'aria.reloadTitle': 'Genindlæs',
        'aria.deleteTitle': 'Slet',

        // Share
        'share.title': 'QR-kode fra QRTool.dk',
        'share.filename': 'qr-kode.png',

        // Scan check
        'scan.ok': 'Kontrolleret: koden kan scannes.',
        'scan.mismatch': 'Koden læses forkert. Gør logoet mindre, eller vælg fejlkorrektion H.',
        'scan.fail': 'Koden kan ikke læses. Brug mere kontrast, gør logoet mindre, eller vælg fejlkorrektion H.',
        'scan.checking': 'Kontrollerer, om koden kan scannes …',

        // Kontrast
        'contrast.label': 'Kontrast',
        'contrast.high': 'stærk kontrast',
        'contrast.good': 'god kontrast',
        'contrast.low': 'svag kontrast',
        'contrast.bad': 'kontrasten er for lav',

        // Geo
        'geo.unsupported': 'Din browser kan ikke finde din placering.',
        'geo.fetching': 'Finder din placering …',
        'geo.useMyLocation': 'Brug min placering',
        'geo.fetched': 'Din placering er sat ind.',
        'geo.denied': 'Du har ikke givet adgang til din placering.',
        'geo.unavailable': 'Din placering kunne ikke findes.',
        'geo.timeout': 'Det tog for lang tid at finde din placering. Prøv igen.',
        'geo.error': 'Din placering kunne ikke findes.',

        // Onboarding
        'onboard.step': 'Trin {n} af {total}',
        'onboard.skip': 'Spring over',
        'onboard.next': 'Næste',
        'onboard.done': 'Forstået',
        'onboard.ariaLabel': 'Kort introduktion',
        'onboard.step1': 'Vælg, hvad koden skal indeholde: et link, WiFi, et visitkort eller en af de andre typer.',
        'onboard.step2': 'Skriv indholdet her. Felterne følger den type, du har valgt.',
        'onboard.step3': 'Koden tegnes, mens du skriver. Vælg et format, og hent, kopiér eller print den her.',

        // History date
        'history.dateLocale': 'da-DK',
    },
    en: {
        // Templates
        'tpl.loaded': 'The template "{name}" is chosen. Enter your own content.',
        'tpl.restaurant': 'See our menu',
        'tpl.wifi': 'Connect to WiFi',
        'tpl.vcard': 'Scan for contact info',
        'tpl.event': 'Add to calendar',
        'tpl.social': 'Follow us',
        'tpl.feedback': 'Give us feedback',
        'tpl.restaurantUrl': 'https://yourrestaurant.com/menu',
        'tpl.socialUrl': 'https://instagram.com/yourusername',
        'tpl.feedbackUrl': 'https://forms.gle/your-form-link',

        // The line under the code
        'state.example': 'Example: opens qrtool.dk',
        'state.notReady': 'Something is missing',
        'state.ready': 'Ready to use',
        'state.readyHint': 'Test it with your phone before you print it',
        'state.printHint': '{size} × {size} cm in print, scans from about {distance} cm away',
        'state.tooLong': 'There is too much content for one code',
        'state.tooLongHint': 'Use fewer characters, or choose lower error correction',
        'hint.text': 'Enter a link, and your own code is drawn here',
        'hint.wifi': 'Enter the network name, and your own code is drawn here',
        'hint.vcard': 'Enter a name, and your own code is drawn here',
        'hint.email': 'Enter an email address, and your own code is drawn here',
        'hint.sms': 'Enter a phone number, and your own code is drawn here',
        'hint.calendar': 'Enter what happens and when, and your own code is drawn here',
        'hint.geo': 'Enter the coordinates, and your own code is drawn here',
        'hint.payment': 'Enter who gets the money, and your own code is drawn here',
        'hint.social': 'Enter your username, and your own code is drawn here',
        'hint.app': 'Enter an app ID or a link, and your own code is drawn here',
        'hint.phone': 'Enter a phone number, and your own code is drawn here',
        'hint.review': 'Enter a Place ID or a link, and your own code is drawn here',
        'btn.download': 'Download {format}',
        'format.png': 'PNG',
        'format.svg': 'SVG',
        'format.pdf': 'PDF',
        'format.jpg': 'JPG',
        'format.webp': 'WebP',
        'aria.example': 'Example of a QR code that opens qrtool.dk',
        'aria.enlarge': 'Your QR code. Type: {type}. Show it large',

        // Error correction hints
        'ec.L': 'Low (about 7%): for screens and clean surfaces',
        'ec.M': 'Medium (about 15%): fine for most uses',
        'ec.Q': 'High (about 25%): for print and surfaces with some wear',
        'ec.H': 'Very high (about 30%): for a logo or outdoor use',

        // Compare style labels
        'style.square': 'Squares',
        'style.rounded': 'Rounded',
        'style.dots': 'Dots',

        // Validation errors
        'err.textRequired': 'Enter a link or a text.',
        'err.templateLink': 'Enter your own link instead of the example.',
        'err.endBeforeStart': 'The end is before the start.',
        'err.ssidRequired': 'Enter the network name.',
        'err.nameRequired': 'Enter a name.',
        'err.invalidEmail': 'The email address looks wrong. Example: name@company.com.',
        'err.urlHttps': 'The link must start with https://',
        'err.emailRequired': 'Enter an email address.',
        'err.eventNameRequired': 'Enter what is happening.',
        'err.startDateRequired': 'Choose when it starts.',
        'err.latRequired': 'Enter the latitude.',
        'err.latRange': 'Latitude must be between -90 and 90.',
        'err.lngRequired': 'Enter the longitude.',
        'err.lngRange': 'Longitude must be between -180 and 180.',
        'err.usernameRequired': 'Enter a username.',
        'err.paypalRequired': 'Enter your PayPal.me username.',
        'err.mobilepayRequired': 'Enter the MobilePay number of the business.',
        'err.mobilepayInvalid': 'Enter a MobilePay number of 5 or 6 digits. Private mobile numbers do not work here.',
        'err.amountInvalid': 'Enter an amount above 0, such as 99.50, with no thousands separator, or leave it empty.',
        'err.appRequired': 'Enter an app ID or a link.',
        'err.appInvalid': 'Enter an app ID (e.g. id123456789) or a link starting with https://',
        'err.phoneRequired': 'Enter a phone number.',
        'err.phoneInvalid': 'Enter a phone number with at least six digits (e.g. +45 12 34 56 78).',
        'err.whatsappInvalid': 'WhatsApp uses a phone number. Enter the digits (e.g. 4512345678).',
        'err.reviewRequired': 'Enter a Place ID or a link.',
        'err.reviewInvalid': 'Enter a Place ID starting with ChIJ (e.g. ChIJN1t_tDeuEmsRUsoyG83frY4), or paste a full link.',

        // Toast messages
        'toast.downloaded': 'The code is downloaded.',
        'toast.printDownloaded': 'The code is downloaded at {mm} mm (300 dpi).',
        'print.at': 'at',
        'print.warn': 'At {mm} mm each module gets only {dots} printer dots (300 dpi), which can make the code hard to scan. The code is version {version} with {modules} × {rows} modules. Use at least {min} mm, or shorter content, which gives a smaller code.',
        'print.strong': 'The code will probably not be readable: at {mm} mm each module gets only {dots} printer dots (300 dpi). The code is version {version} with {modules} × {rows} modules. Use at least {min} mm, or shorter content, which gives a smaller code.',
        'print.batchWarn': 'The longest line ({chars} characters) gives version {version} with {modules} × {rows} modules, and at {mm} mm each module gets only {dots} printer dots (300 dpi). That can make the code hard to scan. Use at least {min} mm, or shorter lines.',
        'print.batchStrong': 'The longest line ({chars} characters) will probably not be readable: version {version} with {modules} × {rows} modules gives only {dots} printer dots per module at {mm} mm (300 dpi). Use at least {min} mm, or shorter lines.',
        'toast.copied': 'The code is copied.',
        'toast.shared': 'The code is shared.',
        'toast.downloadError': 'The file could not be made: ',
        'toast.copyError': 'The code could not be copied. Download it as PNG instead.',
        'toast.copyUnsupported': 'Your browser cannot copy images. Download the code as PNG instead.',
        'toast.blobError': 'The image could not be made. Try a smaller size.',
        'toast.shareUnsupported': 'Your browser cannot share. Try copying instead.',
        'toast.shareImageUnsupported': 'Your browser cannot share images. Try copying instead.',
        'toast.shareError': 'The code could not be shared.',
        'toast.webpUnsupported': 'Your browser cannot make WebP. Choose another format.',
        'toast.logoEcBoosted': 'Error correction is set to very high, so the code can be read with the logo.',
        'toast.logoLoadError': 'The image could not be opened.',

        // Batch
        'batch.enterText': 'Enter at least one line.',
        'batch.max100': '100 codes at a time at most.',
        'batch.jszipMissing': 'The ZIP tool could not be loaded. Check your connection and try again.',
        'batch.generating': 'Making the codes …',
        'batch.loadingZip': 'Loading the ZIP tool …',
        'batch.downloaded': '{n} codes are downloaded as ZIP.',
        'batch.error': 'The codes could not be made: ',
        'batch.preview': '{n} codes are shown below.',
        'batch.sheetDownloaded': 'A4 sheet with {n} codes is downloaded. Pages: {pages}.',

        // CSV
        'csv.empty': 'The CSV file is empty.',
        'csv.noData': 'No data found in the CSV file.',
        'csv.imported': '{n} lines read from the file.',
        'csv.fromColumn': 'From column {col} of {cols}.',
        'csv.truncated': 'Only the first {max} are included.',

        // History
        'history.empty': 'There are no saved codes.',
        'history.noResults': 'No codes match the search.',
        'history.confirmClear': 'Delete the entire history?',
        'history.addedFav': 'Added to favorites',
        'history.removedFav': 'Removed from favorites',
        'history.rename': 'Give the QR code a name:',

        // Type labels
        'type.text': 'Link',
        'type.wifi': 'WiFi',
        'type.vcard': 'Business card',
        'type.email': 'Email',
        'type.sms': 'SMS',
        'type.calendar': 'Calendar',
        'type.geo': 'Place',
        'type.payment': 'Payment',
        'type.social': 'Social media',
        'type.app': 'App',
        'type.phone': 'Phone call',
        'type.review': 'Review',

        // Aria / Announcements
        'aria.qrGenerated': 'Your own code is drawn. Type: {type}.',
        'aria.removeFav': 'Remove from favorites',
        'aria.addFav': 'Add to favorites',
        'aria.rename': 'Give this QR code a name',
        'aria.reload': 'Reload this QR code',
        'aria.delete': 'Delete this QR code from history',
        'aria.removeFavTitle': 'Remove favorite',
        'aria.addFavTitle': 'Add favorite',
        'aria.renameTitle': 'Rename',
        'aria.reloadTitle': 'Reload',
        'aria.deleteTitle': 'Delete',

        // Share
        'share.title': 'QR code from QRTool.dk',
        'share.filename': 'qr-code.png',

        // Scan check
        'scan.ok': 'Checked: the code scans.',
        'scan.mismatch': 'The code reads back wrong. Make the logo smaller, or set error correction to H.',
        'scan.fail': 'The code cannot be read. Use more contrast, make the logo smaller, or set error correction to H.',
        'scan.checking': 'Checking whether the code scans …',

        // Contrast
        'contrast.label': 'Contrast',
        'contrast.high': 'strong contrast',
        'contrast.good': 'good contrast',
        'contrast.low': 'weak contrast',
        'contrast.bad': 'contrast is too low',

        // Geo
        'geo.unsupported': 'Your browser cannot find your location.',
        'geo.fetching': 'Finding your location …',
        'geo.useMyLocation': 'Use my location',
        'geo.fetched': 'Your location is filled in.',
        'geo.denied': 'You have not given access to your location.',
        'geo.unavailable': 'Your location could not be found.',
        'geo.timeout': 'Finding your location took too long. Try again.',
        'geo.error': 'Your location could not be found.',

        // Onboarding
        'onboard.step': 'Step {n} of {total}',
        'onboard.skip': 'Skip',
        'onboard.next': 'Next',
        'onboard.done': 'Got it',
        'onboard.ariaLabel': 'Short introduction',
        'onboard.step1': 'Choose what the code should contain: a link, WiFi, a business card or one of the other types.',
        'onboard.step2': 'Enter the content here. The fields follow the type you have chosen.',
        'onboard.step3': 'The code is drawn as you type. Choose a format, then download, copy or print it here.',

        // History date
        'history.dateLocale': 'en-US',
    }
};

function t(key, params) {
    let str = T[LANG]?.[key] || T.da[key] || key;
    if (params) {
        for (const [k, v] of Object.entries(params)) {
            str = str.replaceAll(`{${k}}`, v);
        }
    }
    return str;
}

// ===========================================
// QR encoding
// ===========================================

// qrcode-generator writes one byte per character by default, so "æ", "ø"
// and "å" become a single byte that most phone scanners show as mojibake.
// The library ships a UTF-8 converter - turn it on before any code is made.
if (typeof qrcode !== 'undefined' && qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
}

// ===========================================
// Elements
// ===========================================

const tool = document.getElementById('tool');
const qrText = document.getElementById('qrText');
const qrColor = document.getElementById('qrColor');
const bgColor = document.getElementById('bgColor');
const transparentBg = document.getElementById('transparentBg');
const qrSize = document.getElementById('qrSize');
const errorCorrection = document.getElementById('errorCorrection');
const fileFormat = document.getElementById('fileFormat');
const qrStyle = document.getElementById('qrStyle');
const downloadBtn = document.getElementById('downloadBtn');
const copyBtn = document.getElementById('copyBtn');
const shareBtn = document.getElementById('shareBtn');
const printBtn = document.getElementById('printBtn');
const compareBtn = document.getElementById('compareBtn');
const qrPreview = document.getElementById('qrPreview');
const qrState = document.getElementById('qrState');
const qrStateHint = document.getElementById('qrStateHint');
const qrStateHintDefault = qrStateHint ? qrStateHint.textContent : '';
const qrAnnouncement = document.getElementById('qrAnnouncement');
const ctaText = document.getElementById('ctaText');
const printSizeMm = document.getElementById('printSizeMm');
const printSizeHint = document.getElementById('printSizeHint');
const printSizeHintDefault = printSizeHint ? printSizeHint.textContent : '';
const printSizeWarning = document.getElementById('printSizeWarning');
const batchPrintWarning = document.getElementById('batchPrintWarning');

const batchInput = document.getElementById('batchInput');
const batchGenerateBtn = document.getElementById('batchGenerateBtn');
const batchSheetBtn = document.getElementById('batchSheetBtn');

const historyList = document.getElementById('historyList');
const clearHistory = document.getElementById('clearHistory');

// The finished code. All three are null while the example is shown, so the
// example can never be downloaded, copied, shared or printed.
let currentQRCanvas = null;
let currentQRSVG = null;
let lastQR = null;
let lastText = '';

// ===========================================
// Messages
// ===========================================

const toastContainer = document.getElementById('toastContainer');

function showToast(message, type = 'success', duration = 4000) {
    if (!toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    // One message at a time: a new one replaces the last
    [...toastContainer.children].forEach(old => old.remove());
    toastContainer.appendChild(toast);
    setTimeout(() => {
        toast.classList.add('toast-exit');
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

// ===========================================
// Types
// ===========================================

const tabButtons = document.querySelectorAll('.tab-button[data-tab]');
const tabContents = document.querySelectorAll('.tab-content');
const tabOrder = ['text', 'wifi', 'vcard', 'email', 'sms', 'calendar', 'geo', 'payment', 'social', 'app', 'phone', 'review'];
let currentTab = (tool && tool.dataset.tool) || 'text';

const moreTypes = document.getElementById('moreTypes');
const moreTypesBtn = document.getElementById('moreTypesBtn');

// A button that opens and closes the panel it names in aria-controls.
function setPanel(button, open) {
    if (!button) return;
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    button.setAttribute('aria-expanded', String(open));
    if (panel) panel.hidden = !open;
}

function wirePanel(button, onToggle) {
    if (!button) return;
    button.addEventListener('click', () => {
        const open = button.getAttribute('aria-expanded') !== 'true';
        setPanel(button, open);
        if (onToggle) onToggle(open);
    });
}

const customColorsBtn = document.getElementById('customColorsBtn');
const moreSettingsBtn = document.getElementById('moreSettingsBtn');
const batchToggle = document.getElementById('batchToggle');
wirePanel(moreTypesBtn);
wirePanel(customColorsBtn, () => updateContrastDisplay());
wirePanel(moreSettingsBtn);
wirePanel(batchToggle);

// On a phone the types are one row that scrolls sideways
function showInRow(button) {
    const row = button.parentElement;
    if (row.scrollWidth > row.clientWidth) row.scrollLeft = button.offsetLeft - (row.clientWidth - button.offsetWidth) / 2;
}
const currentType = document.querySelector('.tab-button[aria-current]');
if (currentType) showInRow(currentType);

function switchToTab(tabName, { focusField = false } = {}) {
    const content = document.querySelector(`.tab-content[data-content="${tabName}"]`);
    if (!content) return;
    clearAllErrors();
    tabButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.tab === tabName)));
    tabContents.forEach(item => item.classList.toggle('active', item === content));
    currentTab = tabName;

    const button = document.querySelector(`.tab-button[data-tab="${tabName}"]`);
    if (button) {
        if (moreTypes && moreTypes.contains(button)) setPanel(moreTypesBtn, true);
        showInRow(button);
    }
    schedulePrintWarning();
    drawCode();
    if (focusField) {
        const field = content.querySelector('input, select, textarea');
        if (field) field.focus();
    }
}

tabButtons.forEach(button => {
    // A mouse click goes on to the first field. The keyboard stays on the button,
    // and on a phone the on-screen keyboard would cover the code.
    button.addEventListener('click', event => {
        const mouse = event.detail > 0 && matchMedia('(hover: hover)').matches;
        switchToTab(button.dataset.tab, { focusField: mouse });
    });
});

// Swipe between types on touch screens
(() => {
    const area = document.querySelector('.input-section');
    if (!area || !tabButtons.length) return;
    let start = null;
    area.addEventListener('touchstart', event => {
        const inField = event.target.closest('input, select, textarea');
        start = inField ? null : { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }, { passive: true });
    area.addEventListener('touchend', event => {
        if (!start) return;
        const dx = event.changedTouches[0].clientX - start.x;
        const dy = event.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx)) return;
        const next = tabOrder[tabOrder.indexOf(currentTab) + (dx < 0 ? 1 : -1)];
        if (next) switchToTab(next);
    }, { passive: true });
})();

// The type pages link to the types and tools that only the front page has.
function openFromHash() {
    const name = location.hash.slice(1);
    if (name === 'batch' && batchToggle) {
        setPanel(batchToggle, true);
        batchToggle.scrollIntoView({ block: 'start' });
        batchInput.focus({ preventScroll: true });
    } else if (tabOrder.includes(name)) {
        switchToTab(name);
    }
}

// ===========================================
// Templates
// ===========================================

const templates = {
    'restaurant-menu': { tab: 'text', link: t('tpl.restaurantUrl'), cta: t('tpl.restaurant') },
    'wifi-guest': { tab: 'wifi', cta: t('tpl.wifi') },
    'business-card': { tab: 'vcard', cta: t('tpl.vcard') },
    'event-invite': { tab: 'calendar', cta: t('tpl.event') },
    'social-link': { tab: 'text', link: t('tpl.socialUrl'), cta: t('tpl.social') },
    'feedback': { tab: 'text', link: t('tpl.feedbackUrl'), cta: t('tpl.feedback') }
};
// The links in the templates show the format. They are not the visitor's own.
const TEMPLATE_LINKS = Object.values(templates).map(item => item.link).filter(Boolean);

document.querySelectorAll('.template-card').forEach(card => {
    card.addEventListener('click', () => {
        const template = templates[card.dataset.template];
        if (!template) return;
        ctaText.value = template.cta;
        if (template.link) qrText.value = template.link;
        switchToTab(template.tab, { focusField: true });
        if (template.link) qrText.select();
        tool.scrollIntoView({ block: 'start' });
        showToast(t('tpl.loaded', { name: card.textContent.trim() }), 'info');
    });
});

// ===========================================
// Colours and contrast
// ===========================================

// WCAG 2.1-kontrast mellem kode og baggrund. QR-læsere er optiske kameraer:
// under 3:1 kan de ikke længere skille kode fra baggrund, og under 4,5:1
// bliver det til at løbe for nogle kameraer.
function hexToRgb(hex) {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex == null ? '' : hex).trim());
    if (!match) return null;
    const body = match[1].length === 3
        ? match[1].split('').map(c => c + c).join('')
        : match[1];
    return {
        r: parseInt(body.slice(0, 2), 16),
        g: parseInt(body.slice(2, 4), 16),
        b: parseInt(body.slice(4, 6), 16)
    };
}

// Relativ luminans: kanalerne lineæriseres før de vægtes
function relativeLuminance(rgb) {
    const channel = value => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

// Returnerer kontrastforholdet mellem 1 og 21, eller null ved ugyldige farver
function contrastRatio(fg, bg) {
    const a = hexToRgb(fg);
    const b = hexToRgb(bg);
    if (!a || !b) return null;
    const luminances = [relativeLuminance(a), relativeLuminance(b)];
    const light = Math.max(...luminances);
    const dark = Math.min(...luminances);
    return (light + 0.05) / (dark + 0.05);
}

function contrastLevel(ratio) {
    if (ratio === null) return null;
    if (ratio >= 7) return 'high';
    if (ratio >= 4.5) return 'good';
    if (ratio >= 3) return 'low';
    return 'bad';
}

function formatContrastRatio(ratio) {
    const rounded = (Math.round(ratio * 10) / 10).toFixed(1);
    return LANG === 'da' ? rounded.replace('.', ',') : rounded;
}

const contrastStatusEl = document.getElementById('contrastStatus');

// A weak contrast is always shown. A good one only while the visitor is
// choosing colours, so the row stays quiet the rest of the time.
function updateContrastDisplay() {
    if (!contrastStatusEl) return;
    // A transparent background is read on the surface the code ends up on, typically white
    const ratio = contrastRatio(qrColor.value, transparentBg.checked ? '#ffffff' : bgColor.value);
    if (ratio === null) {
        contrastStatusEl.hidden = true;
        return;
    }
    const level = contrastLevel(ratio);
    const weak = level === 'low' || level === 'bad';
    const text = `${t('contrast.label')}: ${formatContrastRatio(ratio)}:1, ${t(`contrast.${level}`)}`;
    if (contrastStatusEl.textContent !== text) contrastStatusEl.textContent = text;
    contrastStatusEl.dataset.state = weak ? 'warn' : 'ok';
    contrastStatusEl.className = weak ? 'note warn' : 'note';
    contrastStatusEl.hidden = !weak && customColorsBtn.getAttribute('aria-expanded') !== 'true';
}

function setColors(fg, bg) {
    qrColor.value = fg;
    bgColor.value = bg;
    drawCode();
}

const swapColorsBtn = document.getElementById('swapColors');
if (swapColorsBtn) swapColorsBtn.addEventListener('click', () => setColors(bgColor.value, qrColor.value));

const colorPresets = document.querySelectorAll('.color-preset');
colorPresets.forEach(preset => preset.addEventListener('click', () => {
    transparentBg.checked = false;
    setColors(preset.dataset.fg, preset.dataset.bg);
}));

// ===========================================
// Choices shown as buttons
// ===========================================

const styleCards = document.querySelectorAll('.style-preview-card');
const ecOptions = document.querySelectorAll('.ec-option');
const formatOptions = document.querySelectorAll('.format-option');
const printPresets = document.querySelectorAll('.print-preset');
const printScreenBtn = document.querySelector('.print-screen');
const ecHint = document.getElementById('ecHint');

function choose(select, value) {
    select.value = value;
    schedulePrintWarning();
    drawCode();
}
styleCards.forEach(button => button.addEventListener('click', () => choose(qrStyle, button.dataset.style)));
ecOptions.forEach(button => button.addEventListener('click', () => choose(errorCorrection, button.dataset.ec)));
formatOptions.forEach(button => button.addEventListener('click', () => choose(fileFormat, button.dataset.format)));

// The hidden selects and the fields hold the values. The buttons only show
// them, also when the browser restores the form or a logo raises the correction.
function syncControls() {
    const press = (buttons, chosen) => buttons.forEach(button => button.setAttribute('aria-pressed', String(chosen(button))));
    press(styleCards, button => button.dataset.style === qrStyle.value);
    press(ecOptions, button => button.dataset.ec === errorCorrection.value);
    press(formatOptions, button => button.dataset.format === fileFormat.value);
    press(colorPresets, button => !transparentBg.checked && button.dataset.fg === qrColor.value && button.dataset.bg === bgColor.value);
    press(printPresets, button => button.dataset.mm === printSizeMm.value);
    if (printScreenBtn) printScreenBtn.setAttribute('aria-pressed', String(!parsePrintSizeMm()));

    const hint = t(`ec.${errorCorrection.value}`);
    if (ecHint && ecHint.textContent !== hint) ecHint.textContent = hint;
    [qrColor, bgColor].forEach(input => {
        const value = input.parentElement && input.parentElement.querySelector('.color-value');
        if (value) value.textContent = input.value;
    });
    bgColor.disabled = transparentBg.checked;
    downloadBtn.textContent = t('btn.download', { format: t(`format.${fileFormat.value || 'png'}`) });
    updateContrastDisplay();
    updatePrintSizeHint();
}

// ===========================================
// Logo
// ===========================================

const logoDropzone = document.getElementById('logoDropzone');
const logoFileInput = document.getElementById('logoFileInput');
const logoDropzoneContent = document.getElementById('logoDropzoneContent');
const logoPreviewWrap = document.getElementById('logoPreviewWrap');
const logoPreviewImg = document.getElementById('logoPreviewImg');
const logoBrowseBtn = document.getElementById('logoBrowseBtn');
const logoRemoveBtn = document.getElementById('logoRemoveBtn');
const logoSizeInput = document.getElementById('logoSize');
const logoSizeValue = document.getElementById('logoSizeValue');

let currentLogoImage = null;
let currentLogoObjectUrl = null;

if (logoDropzone) {
    logoBrowseBtn.addEventListener('click', () => logoFileInput.click());
    logoDropzone.addEventListener('dragover', event => {
        event.preventDefault();
        logoDropzone.classList.add('dragover');
    });
    logoDropzone.addEventListener('dragleave', event => {
        if (!logoDropzone.contains(event.relatedTarget)) logoDropzone.classList.remove('dragover');
    });
    logoDropzone.addEventListener('drop', event => {
        event.preventDefault();
        logoDropzone.classList.remove('dragover');
        const file = event.dataTransfer.files[0];
        if (file && file.type.startsWith('image/')) handleLogoFile(file);
    });
    logoFileInput.addEventListener('change', event => {
        const file = event.target.files[0];
        if (file) handleLogoFile(file);
    });
    logoRemoveBtn.addEventListener('click', () => {
        removeLogo();
        logoBrowseBtn.focus();
    });
    logoSizeInput.addEventListener('input', () => { logoSizeValue.textContent = logoSizeInput.value; });
}

function releaseLogoUrl() {
    if (currentLogoObjectUrl) URL.revokeObjectURL(currentLogoObjectUrl);
    currentLogoObjectUrl = null;
}

function handleLogoFile(file) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
        releaseLogoUrl();
        currentLogoObjectUrl = url;
        currentLogoImage = img;
        logoPreviewImg.src = url;
        const hadFocus = document.activeElement === logoBrowseBtn;
        logoDropzoneContent.hidden = true;
        logoPreviewWrap.hidden = false;
        if (hadFocus) logoRemoveBtn.focus();

        // A logo covers part of the code, so it needs the strongest correction
        if (errorCorrection.value === 'L' || errorCorrection.value === 'M') {
            errorCorrection.value = 'H';
            showToast(t('toast.logoEcBoosted'), 'info');
        }
        drawCode();
    };
    img.onerror = () => {
        URL.revokeObjectURL(url);
        showToast(t('toast.logoLoadError'), 'error');
    };
    img.src = url;
    logoFileInput.value = '';
}

function removeLogo() {
    releaseLogoUrl();
    currentLogoImage = null;
    logoPreviewImg.removeAttribute('src');
    logoDropzoneContent.hidden = false;
    logoPreviewWrap.hidden = true;
    logoFileInput.value = '';
    drawCode();
}

// The white plate and the logo in the middle of a code with side `size`. The
// logo keeps its proportions inside the chosen size. Shared by canvas, SVG and PDF.
function logoBox(size, logoW, logoH) {
    const side = size * parseInt(logoSizeInput?.value || 25) / 100;
    const ratio = logoW > 0 && logoH > 0 ? logoW / logoH : 1;
    const w = ratio >= 1 ? side : side * ratio;
    const h = ratio >= 1 ? side / ratio : side;
    const pad = side * 0.1;
    return {
        image: { x: (size - w) / 2, y: (size - h) / 2, w, h },
        plate: { x: (size - w) / 2 - pad, y: (size - h) / 2 - pad, w: w + pad * 2, h: h + pad * 2, r: side * 0.08 }
    };
}

function logoSize() {
    return [currentLogoImage.naturalWidth || currentLogoImage.width, currentLogoImage.naturalHeight || currentLogoImage.height];
}

function drawLogoOnCanvas(canvas) {
    if (!currentLogoImage) return;
    const ctx = canvas.getContext('2d');
    const { image, plate } = logoBox(canvas.width, ...logoSize());
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(plate.x, plate.y, plate.w, plate.h, plate.r);
    else ctx.rect(plate.x, plate.y, plate.w, plate.h);
    ctx.fill();
    ctx.drawImage(currentLogoImage, image.x, image.y, image.w, image.h);
}

// The logo as a PNG inside the SVG file, so the file works on its own
function logoDataUrl() {
    const max = 512;
    const [w, h] = logoSize().map(value => value || max);
    const scale = Math.min(1, max / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d').drawImage(currentLogoImage, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
}

// ===========================================
// Text below the code
// ===========================================

const CAPTION_FONT = 'Arial, Helvetica, sans-serif';

function captionText() {
    return ctaText ? ctaText.value.trim() : '';
}

// Font size for the caption as a share of the code's side: 6 %, or less if the
// text would run past the edges.
function captionFontShare(text) {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `bold 100px ${CAPTION_FONT}`;
    const measured = ctx.measureText(text);
    const width = measured && measured.width ? measured.width / 100 : 0;
    return width ? Math.min(0.06, 0.92 / width) : 0.06;
}

function drawCTAOnCanvas(canvas, size) {
    const text = captionText();
    if (!text) return;
    const ctx = canvas.getContext('2d');
    ctx.font = `bold ${size * captionFontShare(text)}px ${CAPTION_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = qrColor.value;
    ctx.fillText(text, canvas.width / 2, size + (canvas.height - size) / 2);
}

// ===========================================
// Content of the code
// ===========================================

// vCard 3.0. Names and text are escaped, so ; , : and \ do not break the
// structure. Phone, email and link stay raw, as RFC 2426 says.
function buildVCard(values) {
    if (!values.firstName && !values.lastName) return null;
    const esc = s => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/:/g, '\\:');
    const lines = ['BEGIN:VCARD', 'VERSION:3.0',
        `N:${esc(values.lastName)};${esc(values.firstName)};;;`,
        `FN:${esc([values.firstName, values.lastName].filter(Boolean).join(' '))}`];
    if (values.org) lines.push(`ORG:${esc(values.org)}`);
    if (values.title) lines.push(`TITLE:${esc(values.title)}`);
    if (values.phone) lines.push(`TEL;TYPE=CELL:${values.phone}`);
    if (values.email) lines.push(`EMAIL:${values.email}`);
    if (values.website) lines.push(`URL:${values.website}`);
    if (values.address) lines.push(`ADR;TYPE=WORK:;;${esc(values.address)};;;;`);
    lines.push('END:VCARD');
    return lines.join('\n');
}

// Text values in iCalendar (RFC 5545): escape \ ; , and line breaks
function escapeICal(text) {
    return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function fieldValue(id) {
    const field = document.getElementById(id);
    return field ? field.value.trim() : '';
}

// MobilePay's own payment link only takes the number of a business or an association. Private numbers have eight digits.
const MOBILEPAY_NUMBER = /^\d{5,6}$/;
const mobilePayNumber = () => fieldValue('mobilepayPhone').replace(/\s/g, '');
// The amount with a point, '' when the field is empty, or null when it cannot be
// paid. The fields are text: an English browser drops the comma from a number
// field, so 99,50 became 9950.
const paymentAmount = id => {
    const typed = fieldValue(id);
    if (!typed) return '';
    const parts = /^0*(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(typed);
    if (!parts) return null;
    const amount = parts[2] ? `${parts[1]}.${parts[2]}` : parts[1];
    return Number(amount) > 0 ? amount : null;
};

// Get QR data based on current tab
function getQRData() {
    switch (currentTab) {
        case 'text':
            return qrText.value.trim();

        case 'wifi':
            const ssid = document.getElementById('wifiSSID').value.trim();
            const password = document.getElementById('wifiPassword').value;
            const encryption = document.getElementById('wifiEncryption').value;
            const hidden = document.getElementById('wifiHidden').checked ? 'true' : 'false';

            if (!ssid) return null;

            // Escape special chars per WiFi QR spec
            const escWifi = s => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/"/g, '\\"');
            return `WIFI:T:${encryption};S:${escWifi(ssid)};P:${escWifi(password)};H:${hidden};;`;

        case 'vcard':
            return buildVCard({
                firstName: fieldValue('vcardFirstName'),
                lastName: fieldValue('vcardLastName'),
                org: fieldValue('vcardOrg'),
                title: fieldValue('vcardTitle'),
                phone: fieldValue('vcardPhone'),
                email: fieldValue('vcardEmail'),
                website: fieldValue('vcardWebsite'),
                address: fieldValue('vcardAddress')
            });

        case 'email':
            const emailTo = document.getElementById('emailTo').value.trim();
            const subject = document.getElementById('emailSubject').value.trim();
            const body = document.getElementById('emailBody').value.trim();

            if (!emailTo) return null;

            return `mailto:${emailTo}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

        case 'sms':
            const smsPhone = document.getElementById('smsPhone').value.trim();
            const smsMessage = document.getElementById('smsMessage').value.trim();

            if (!smsPhone) return null;

            return `sms:${smsPhone}?body=${encodeURIComponent(smsMessage)}`;

        case 'calendar':
            const calTitle = document.getElementById('calTitle').value.trim();
            const calLocation = document.getElementById('calLocation').value.trim();
            const calStart = document.getElementById('calStart').value;
            const calEnd = document.getElementById('calEnd').value;
            const calDescription = document.getElementById('calDescription').value.trim();

            if (!calTitle || !calStart) return null;

            // Convert to iCalendar format
            const formatDate = (dateStr) => {
                if (!dateStr) return '';
                // The field is a datetime-local value: the wall-clock time the
                // user typed. Pass it straight through. Going via
                // Date().toISOString() would move midnight in Danish time to
                // the previous day, and the result would depend on the timezone
                // the page happened to run in.
                const [date, time = '00:00'] = dateStr.split('T');
                const [y, m, d] = date.split('-');
                const [hh, mi, ss] = `${time}:00`.split(':');
                return `${y}${m}${d}T${hh}${mi}${ss}`;
            };

            let ical = 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\n';
            ical += `SUMMARY:${escapeICal(calTitle)}\n`;
            if (calLocation) ical += `LOCATION:${escapeICal(calLocation)}\n`;
            ical += `DTSTART:${formatDate(calStart)}\n`;
            if (calEnd) ical += `DTEND:${formatDate(calEnd)}\n`;
            if (calDescription) ical += `DESCRIPTION:${escapeICal(calDescription)}\n`;
            ical += 'END:VEVENT\nEND:VCALENDAR';

            return ical;

        case 'geo':
            const geoLat = parseFloat(document.getElementById('geoLat').value.trim());
            const geoLng = parseFloat(document.getElementById('geoLng').value.trim());
            const geoLabel = document.getElementById('geoLabel').value.trim();

            if (isNaN(geoLat) || isNaN(geoLng)) return null;

            if (geoLabel) {
                return `geo:0,0?q=${geoLat},${geoLng}(${encodeURIComponent(geoLabel)})`;
            }
            return `geo:${geoLat},${geoLng}`;

        case 'payment':
            const paymentType = document.getElementById('paymentType').value;
            if (paymentType === 'paypal') {
                const username = document.getElementById('paypalUsername').value.trim();
                const amount = paymentAmount('paypalAmount');
                if (!username || amount === null) return null;
                let url = `https://paypal.me/${username}`;
                if (amount) url += `/${amount}`;
                return url;
            } else {
                const number = mobilePayNumber();
                const amount = paymentAmount('mobilepayAmount');
                if (!MOBILEPAY_NUMBER.test(number) || amount === null) return null;
                const comment = document.getElementById('mobilepayComment').value.trim();
                let params = `phone=${number}`;
                if (amount) params += `&amount=${amount}`;
                if (comment) params += `&comment=${encodeURIComponent(comment)}&lock=1`; // the customer cannot change the comment
                return `https://mobilepay.dk/erhverv/betalingslink/betalingslink-svar?${params}`;
            }

        case 'social':
            const socialPlatform = document.getElementById('socialPlatform').value;
            const socialUsername = document.getElementById('socialUsername').value.trim();
            if (!socialUsername) return null;

            if (socialPlatform === 'whatsapp') {
                const waDigits = socialUsername.replace(/\D/g, '');
                if (!waDigits) return null;
                return `https://wa.me/${waDigits}`;
            }

            const socialUrls = {
                instagram: `https://instagram.com/${socialUsername}`,
                facebook: `https://facebook.com/${socialUsername}`,
                linkedin: `https://linkedin.com/in/${socialUsername}`,
                tiktok: `https://tiktok.com/@${socialUsername}`,
                youtube: `https://youtube.com/@${socialUsername}`,
                x: `https://x.com/${socialUsername}`,
                snapchat: `https://snapchat.com/add/${socialUsername}`,
                github: `https://github.com/${socialUsername}`
            };
            return socialUrls[socialPlatform] || null;

        case 'app':
            const appPlatform = document.getElementById('appPlatform').value;
            const appInput = document.getElementById('appId').value.trim();
            if (!appInput) return null;

            // A pasted store link is used as-is; otherwise build the store link.
            if (/^https?:\/\//i.test(appInput)) return appInput;

            if (appPlatform === 'android') {
                return `https://play.google.com/store/apps/details?id=${encodeURIComponent(appInput)}`;
            }
            const appIdDigits = appInput.replace(/^id/i, '').replace(/\D/g, '');
            if (!appIdDigits) return null;
            return `https://apps.apple.com/app/id${appIdDigits}`;

        case 'phone':
            const phoneRaw = document.getElementById('phoneNumber').value.trim();
            if (!phoneRaw) return null;
            const phoneDigits = phoneRaw.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
            if (phoneDigits.replace(/\D/g, '').length < 6) return null;
            return `tel:${phoneDigits}`;

        case 'review': {
            const reviewInput = document.getElementById('reviewPlaceId').value.trim();
            if (!reviewInput) return null;

            // A pasted link is used as-is, but a Google review link with a place id
            // parameter is normalised so the code always opens the review form.
            if (/^https?:\/\//i.test(reviewInput)) {
                const pastedId = /[?&]place_?id=([^&\s]+)/i.exec(reviewInput);
                if (pastedId && /^[A-Za-z0-9_-]+$/.test(pastedId[1])) {
                    return `https://search.google.com/local/writereview?placeid=${pastedId[1]}`;
                }
                return reviewInput;
            }

            // Google place ids start with ChIJ; anything else is a typo.
            if (!/^ChIJ[A-Za-z0-9_-]{5,}$/.test(reviewInput)) return null;
            return `https://search.google.com/local/writereview?placeid=${reviewInput}`;
        }

        default:
            return null;
    }
}

// ===========================================
// What is missing or wrong in the fields
// ===========================================

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Problems in the fields of the current type. `missing` is not nagged about
// while the visitor types, `invalid` is shown when the field is left.
function formProblems() {
    const problems = [];
    const missing = (field, key) => problems.push({ field, message: t(key), kind: 'missing' });
    const invalid = (field, key) => problems.push({ field, message: t(key), kind: 'invalid' });
    const need = (field, key) => {
        const value = fieldValue(field);
        if (!value) missing(field, key);
        return value;
    };

    switch (currentTab) {
        case 'text': {
            const value = need('qrText', 'err.textRequired');
            if (TEMPLATE_LINKS.includes(value)) missing('qrText', 'err.templateLink');
            break;
        }
        case 'wifi':
            need('wifiSSID', 'err.ssidRequired');
            break;
        case 'vcard': {
            if (!fieldValue('vcardFirstName') && !fieldValue('vcardLastName')) missing('vcardFirstName', 'err.nameRequired');
            const email = fieldValue('vcardEmail');
            const website = fieldValue('vcardWebsite');
            if (email && !EMAIL_PATTERN.test(email)) invalid('vcardEmail', 'err.invalidEmail');
            if (website && !/^https?:\/\/.+/.test(website)) invalid('vcardWebsite', 'err.urlHttps');
            break;
        }
        case 'email': {
            const to = need('emailTo', 'err.emailRequired');
            if (to && !EMAIL_PATTERN.test(to)) invalid('emailTo', 'err.invalidEmail');
            break;
        }
        case 'sms':
            need('smsPhone', 'err.phoneRequired');
            break;
        case 'calendar': {
            need('calTitle', 'err.eventNameRequired');
            const start = need('calStart', 'err.startDateRequired');
            const end = fieldValue('calEnd');
            // Both are YYYY-MM-DDTHH:MM, so they sort as text
            if (start && end && end < start) invalid('calEnd', 'err.endBeforeStart');
            break;
        }
        case 'geo': {
            const lat = need('geoLat', 'err.latRequired');
            if (lat && !(Math.abs(parseFloat(lat)) <= 90)) invalid('geoLat', 'err.latRange');
            const lng = need('geoLng', 'err.lngRequired');
            if (lng && !(Math.abs(parseFloat(lng)) <= 180)) invalid('geoLng', 'err.lngRange');
            break;
        }
        case 'social': {
            const user = need('socialUsername', 'err.usernameRequired');
            if (user && fieldValue('socialPlatform') === 'whatsapp' && !/\d/.test(user)) invalid('socialUsername', 'err.whatsappInvalid');
            break;
        }
        case 'payment': {
            if (fieldValue('paymentType') === 'paypal') need('paypalUsername', 'err.paypalRequired');
            else if (need('mobilepayPhone', 'err.mobilepayRequired') && !MOBILEPAY_NUMBER.test(mobilePayNumber())) invalid('mobilepayPhone', 'err.mobilepayInvalid');
            const amountId = fieldValue('paymentType') === 'paypal' ? 'paypalAmount' : 'mobilepayAmount';
            if (paymentAmount(amountId) === null) invalid(amountId, 'err.amountInvalid');
            break;
        }
        case 'app': {
            const app = need('appId', 'err.appRequired');
            const pattern = fieldValue('appPlatform') === 'android' ? /^[A-Za-z][\w]*(\.[\w]+)+$/ : /\d/;
            if (app && !/^https?:\/\//i.test(app) && !pattern.test(app)) invalid('appId', 'err.appInvalid');
            break;
        }
        case 'phone': {
            const phone = need('phoneNumber', 'err.phoneRequired');
            if (phone && phone.replace(/\D/g, '').length < 6) invalid('phoneNumber', 'err.phoneInvalid');
            break;
        }
        case 'review': {
            const place = need('reviewPlaceId', 'err.reviewRequired');
            if (place && !/^https?:\/\//i.test(place) && !/^ChIJ[A-Za-z0-9_-]{5,}$/.test(place)) invalid('reviewPlaceId', 'err.reviewInvalid');
            break;
        }
    }
    return problems;
}

function setFieldError(fieldId, message) {
    const errorEl = document.getElementById(fieldId + 'Error');
    const field = document.getElementById(fieldId);
    if (!errorEl || !field) return;
    errorEl.textContent = message;
    if (message) {
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute('aria-describedby', fieldId + 'Error');
    } else {
        field.removeAttribute('aria-invalid');
        field.removeAttribute('aria-describedby');
    }
}

function clearAllErrors() {
    document.querySelectorAll('.field-error').forEach(error => setFieldError(error.id.replace(/Error$/, ''), ''));
}

// Shows every problem at its field. Used when the visitor asks for the file.
function validateForm() {
    clearAllErrors();
    const problems = formProblems();
    problems.forEach(problem => setFieldError(problem.field, problem.message));
    return problems.length === 0;
}

['input', 'change'].forEach(eventType => {
    document.addEventListener(eventType, event => {
        const field = event.target;
        if (!field.id || !document.getElementById(field.id + 'Error')) return;
        const problem = eventType === 'change' && formProblems().find(item => item.field === field.id && item.kind === 'invalid');
        const hadError = field.getAttribute('aria-invalid') === 'true';
        setFieldError(field.id, problem ? problem.message : '');
        // Focus has left the field by now, so say the message too. Emptied on the next edit, so the same one can be said again.
        if (qrAnnouncement && (problem || hadError)) qrAnnouncement.textContent = problem ? problem.message : '';
    });
});

// ===========================================
// Drawing
// ===========================================

const EXAMPLE_TEXT = 'https://qrtool.dk';
let drawTimer;

function encodeQR(text) {
    const qr = qrcode(0, errorCorrection.value);
    qr.addData(text);
    qr.make();
    return qr;
}

function scheduleDraw() {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(drawCode, 150);
}

// Draws the visitor's own code, or the example until the fields hold enough.
// Runs on every change, so it never moves focus or scrolls.
function drawCode() {
    clearTimeout(drawTimer);
    syncControls();
    const problems = formProblems();
    const text = problems.length ? null : getQRData();
    if (!text) {
        showExample(problems);
        return;
    }
    let qr;
    try {
        qr = encodeQR(text);
    } catch {
        // The library throws when the content does not fit in the largest code
        showExample([{ message: t('state.tooLongHint') }], t('state.tooLong'));
        return;
    }
    const firstCode = !lastQR;
    lastQR = qr;
    lastText = text;
    schedulePrintWarning();
    paintCode(qr);

    const mm = parsePrintSizeMm();
    setState(t('state.ready'), mm ? t('state.printHint', { size: formatCm(mm), distance: Math.round(mm) }) : t('state.readyHint'));
    if (firstCode && qrAnnouncement) qrAnnouncement.textContent = t('aria.qrGenerated', { type: t('type.' + currentTab) });
    scheduleScanCheck(text);
    redrawCompare();
}

function paintCode(qr) {
    const size = parseInt(qrSize.value);
    qrPreview.innerHTML = '';
    if (fileFormat.value === 'svg') {
        currentQRSVG = codeSvg(qr);
        currentQRCanvas = null;
        qrPreview.innerHTML = currentQRSVG;
        // The scan check reads pixels, so give it a copy it can read
        qrScanCanvas = renderQRCanvas(qr, size);
    } else {
        currentQRCanvas = renderQRCanvas(qr, size);
        currentQRSVG = null;
        qrPreview.appendChild(currentQRCanvas);
        qrScanCanvas = currentQRCanvas;
    }
    qrPreview.classList.toggle('transparent', transparentBg.checked);
    // The finished code opens in a large view
    qrPreview.dataset.ready = '';
    qrPreview.setAttribute('role', 'button');
    qrPreview.setAttribute('tabindex', '0');
    qrPreview.setAttribute('aria-label', t('aria.enlarge', { type: t('type.' + currentTab) }));
}

function lookIsDefault() {
    return qrStyle.value === 'square' && qrColor.value === '#000000' && bgColor.value === '#ffffff'
        && !transparentBg.checked && !currentLogoImage && !captionText();
}

// The example shows the chosen look, but it is never the current code.
function showExample(problems, title) {
    const drawn = Boolean(lastQR || currentQRCanvas || currentQRSVG);
    lastQR = currentQRCanvas = currentQRSVG = qrScanCanvas = null;
    lastText = '';
    cancelScanCheck();
    schedulePrintWarning();
    // The page comes with the plain example, so there is nothing to draw at first
    if (drawn || !lookIsDefault() || qrPreview.dataset.painted) {
        qrPreview.innerHTML = '';
        qrPreview.appendChild(renderQRCanvas(encodeQR(EXAMPLE_TEXT), 512));
        qrPreview.dataset.painted = 'true';
    }
    qrPreview.classList.toggle('transparent', transparentBg.checked);
    delete qrPreview.dataset.ready;
    qrPreview.setAttribute('role', 'img');
    qrPreview.removeAttribute('tabindex');
    qrPreview.setAttribute('aria-label', t('aria.example'));

    const invalid = problems.find(problem => problem.kind === 'invalid');
    const hint = title || invalid || hasContent() ? (invalid || problems[0] || {}).message : '';
    setState(title || t('state.example'), hint || typeHint());
    // A mistake already shown at its field matters more than the example: leaving
    // the field quickly must not replace the message before it is read.
    const shown = problems.find(problem => problem.kind === 'invalid' && document.getElementById(problem.field)?.getAttribute('aria-invalid') === 'true');
    const message = title || (shown ? shown.message : t('state.example'));
    if (drawn && qrAnnouncement && qrAnnouncement.textContent !== message) qrAnnouncement.textContent = message;
    redrawCompare();
}

function setState(title, hint) {
    if (qrState && qrState.textContent !== title) qrState.textContent = title;
    if (qrStateHint && qrStateHint.textContent !== hint) qrStateHint.textContent = hint;
}

function typeHint() {
    const key = `hint.${currentTab}`;
    const text = t(key);
    return text === key ? qrStateHintDefault : text;
}

// Has the visitor typed anything in the fields of this type?
function hasContent() {
    const content = document.querySelector(`.tab-content[data-content="${currentTab}"]`);
    return Boolean(content) && [...content.querySelectorAll('textarea, input:not([type="checkbox"])')].some(field => field.value.trim());
}

function formatCm(mm) {
    const cm = String(Math.round(mm) / 10);
    return LANG === 'da' ? cm.replace('.', ',') : cm;
}

// The code the visitor asked for, or false after saying what is missing.
function generateQRCode() {
    const valid = validateForm();
    drawCode();
    if (!valid) {
        const [problem] = formProblems();
        const field = document.getElementById(problem.field);
        if (field) {
            field.focus();
            if (TEMPLATE_LINKS.includes(field.value)) field.select();
        }
        setState(t('state.notReady'), problem.message);
        return false;
    }
    if (!lastQR) showToast(t('state.tooLong'), 'error');
    return Boolean(lastQR);
}

// The finished code as SVG, with logo and text below it
function codeSvg(qr) {
    return toSvgString(qr, QUIET_ZONE_MODULES, qrStyle.value, { logo: currentLogoImage, caption: captionText() });
}

// Paints the code on a new canvas, including logo and text below it
function renderQRCanvas(qr, size) {
    const hasCaption = Boolean(captionText());
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size + (hasCaption ? Math.round(size * 0.1) : 0);
    drawCanvas(qr, size, canvas, qrStyle.value);
    drawLogoOnCanvas(canvas);
    if (hasCaption) drawCTAOnCanvas(canvas, size);
    return canvas;
}

if (tool) {
    // A history search or a batch list does not change the code
    const redraws = target => !target.closest || !target.closest('.batch-section');
    tool.addEventListener('input', event => { if (redraws(event.target)) scheduleDraw(); });
    tool.addEventListener('change', event => { if (redraws(event.target)) scheduleDraw(); });
}

// Printstørrelse: omregner millimeter til pixels ved et givet dpi
function mmToPixels(mm, dpi = 300) {
    return Math.round((mm / 25.4) * dpi);
}

// Læs printstørrelsen i mm fra feltet; null hvis tom eller ugyldig.
// Værdien klampes til feltets grænser (5–300 mm), så et tastet 5000 ikke
// laver en flere gigabyter stor canvas.
function parsePrintSizeMm() {
    if (!printSizeMm) return null;
    const mm = parseFloat(printSizeMm.value);
    if (!Number.isFinite(mm) || mm <= 0) return null;
    return Math.min(300, Math.max(5, mm));
}

// Vis mm og den tæilhørende pixelstørrelse ved 300 dpi under feltet
function updatePrintSizeHint() {
    if (!printSizeHint) return;
    const mm = parsePrintSizeMm();
    printSizeHint.hidden = !mm;
    if (!mm) {
        printSizeHint.textContent = printSizeHintDefault;
        return;
    }
    const px = mmToPixels(mm);
    printSizeHint.textContent = `${mm} mm = ${px} × ${px} px ${t('print.at')} 300 dpi`;
}

// Printadvarsel: Denso Wave anbefaler mindst 4 printerpunkter pr. modul for stabil
// aflæsning. Under 2 punkter er koden så godt som ulæselig. Ren funktion, så
// grænserne kan testes uden DOM; stille zone regnes med, fordi den fylder med
// i den fysiske størrelse.
const PRINT_MIN_DOTS = 4;
const PRINT_STRONG_DOTS = 2;

function printWarning(moduleCount, mm, dpi = 300, quietZoneModules = QUIET_ZONE_MODULES) {
    const totalModules = moduleCount + 2 * quietZoneModules;
    const dotsPerModule = (mm / totalModules) / 25.4 * dpi;
    const minMm = PRINT_MIN_DOTS / dpi * 25.4 * totalModules;
    // Små tolerancer, så præcis 4 punkter (afrundingsfejl i flydende tal) ikke advarer
    const eps = 1e-9;
    let level = 'none';
    if (dotsPerModule < PRINT_STRONG_DOTS - eps) level = 'strong';
    else if (dotsPerModule < PRINT_MIN_DOTS - eps) level = 'warn';
    return { level, dotsPerModule, minMm, moduleCount, version: (moduleCount - 17) / 4 };
}

// Tekst til advarslen; null hvis koden er stor nok. kind er 'single' eller 'batch'.
function printWarningText(moduleCount, mm, kind, chars) {
    const w = printWarning(moduleCount, mm);
    if (w.level === 'none') return null;
    const dots = w.dotsPerModule.toFixed(1);
    const keys = {
        single: { warn: 'print.warn', strong: 'print.strong' },
        batch: { warn: 'print.batchWarn', strong: 'print.batchStrong' }
    };
    const key = keys[kind][w.level];
    return t(key, {
        mm: String(mm),
        dots: LANG === 'da' ? dots.replace('.', ',') : dots,
        version: w.version,
        modules: w.moduleCount,
        rows: w.moduleCount,
        min: Math.ceil(w.minMm),
        chars
    });
}

// Antal moduler for et indhold i det valgte korrektionsniveau; null hvis det ikke kan kodes
function moduleCountFor(text) {
    try {
        return encodeQR(text).getModuleCount();
    } catch {
        return null;
    }
}

// Opdaterer advarslerne under printfeltet og ved batch-knapperne. De er
// live-regioner, så en skærmlæser læser dem op. Intet blokeres.
function updatePrintWarning() {
    if (!printSizeWarning && !batchPrintWarning) return;
    const mm = parsePrintSizeMm();
    const format = fileFormat ? fileFormat.value : 'png';
    let single = '';
    let batch = '';

    if (mm && printSizeWarning && format !== 'svg') {
        let data = null;
        try { data = getQRData(); } catch { data = null; }
        const count = data ? moduleCountFor(data) : null;
        if (count) single = printWarningText(count, mm, 'single') || '';
    }

    if (mm && batchPrintWarning && format === 'pdf') {
        const lines = getBatchLines();
        if (lines.length) {
            const longest = lines.reduce((a, b) => (b.length > a.length ? b : a));
            const count = moduleCountFor(longest);
            if (count) batch = printWarningText(count, mm, 'batch', longest.length) || '';
        }
    }

    if (printSizeWarning) printSizeWarning.textContent = single;
    if (batchPrintWarning) batchPrintWarning.textContent = batch;
}

var printWarningTimer;
function schedulePrintWarning() {
    clearTimeout(printWarningTimer);
    printWarningTimer = setTimeout(updatePrintWarning, 150);
}

// Genmal den senest genererede kode i printstørrelsen, så download matcher previewet
function renderPrintCanvas(mm) {
    if (!lastQR) return null;
    return renderQRCanvas(lastQR, mmToPixels(mm));
}

// Print size: the field and the buttons with common sizes
if (printSizeMm) {
    const setPrintSize = value => {
        printSizeMm.value = value;
        updatePrintWarning();
        drawCode();
    };
    printPresets.forEach(button => button.addEventListener('click', () => setPrintSize(button.dataset.mm)));
    if (printScreenBtn) printScreenBtn.addEventListener('click', () => setPrintSize(''));
    // The content, the correction, the format and the size all change how fine the code gets
    document.addEventListener('input', schedulePrintWarning);
    document.addEventListener('change', schedulePrintWarning);
}

// ===========================================
// Scan-kontrol — læs den færdige kode igen med samme dekoder en telefon bruger
// ===========================================

let qrScanCanvas = null;
const scanStatusEl = document.getElementById('scanStatus');
let scanCheckTimer;

function setScanStatus(message, state) {
    if (!scanStatusEl) return;
    scanStatusEl.textContent = message;
    scanStatusEl.dataset.state = state;
    scanStatusEl.className = state === 'warn' ? 'scan-status warn' : 'scan-status';
    scanStatusEl.hidden = !message;
}

function cancelScanCheck() {
    clearTimeout(scanCheckTimer);
    scanCheckRun++;
    setScanStatus('', 'ok');
}

// jsQR (257 KB) og JSZip (98 KB) hentes først, når de bruges, så de ikke
// koster hovedtråden noget ved første indlæsning. Service workeren cacher dem
// ved brug, så scan og ZIP-download også virker offline bagefter.
let scanCheckRun = 0;
const lazyLibs = {};

function loadLib(src, isLoaded) {
    if (isLoaded()) return Promise.resolve(true);
    if (!lazyLibs[src]) {
        lazyLibs[src] = new Promise((resolve) => {
            try {
                const script = document.createElement('script');
                script.src = src;
                script.onload = () => resolve(isLoaded());
                script.onerror = () => resolve(false);
                document.head.appendChild(script);
            } catch {
                resolve(false);
            }
        }).then((ok) => {
            // Et mislykket forsøg (offline første gang) må kunne gentages
            if (!ok) delete lazyLibs[src];
            return ok;
        });
    }
    return lazyLibs[src];
}

const loadJsQR = () => loadLib('/lib/jsQR.min.js', () => typeof jsQR !== 'undefined');
const loadJSZip = () => loadLib('/lib/jszip.min.js', () => typeof JSZip !== 'undefined');

// Kør i tomgang, så hentning og parsing af jsQR ikke konkurrerer med input
function whenIdle(fn) {
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(fn, { timeout: 3000 });
    } else {
        setTimeout(fn, 250);
    }
}

function scheduleScanCheck(text) {
    if (!qrPreview) return;
    clearTimeout(scanCheckTimer);
    const run = ++scanCheckRun;
    if (typeof jsQR === 'undefined') {
        // Første kode på siden: hent jsQR i tomgang og kontrollér bagefter
        whenIdle(() => {
            loadJsQR().then((ok) => {
                if (ok && run === scanCheckRun) scheduleScanCheck(text);
            });
        });
        return;
    }
    // Dekodning koster op mod 100 ms på 2048 px, så den venter, til der er ro på
    // felterne. Et tidligere resultat bliver stående så længe, så linjen ikke blinker.
    if (scanStatusEl && scanStatusEl.hidden) setScanStatus(t('scan.checking'), 'checking');
    scanCheckTimer = setTimeout(() => updateScanStatus(text), 400);
}

// Læser pixels fra et canvas tilbage med jsQR og returnerer indholdet
function decodeQRCanvas(canvas) {
    if (!canvas) return null;

    // QR-koden er kvadratisk; et evt. CTA-bånd under den skal ikke læses med
    const side = Math.min(canvas.width, canvas.height);
    let ctx = canvas.getContext('2d');

    // En transparent PNG læses på en hvid overflade, så læg den på hvid: ellers
    // tæller de gennemsigtige pixels som sort, og kontrollen slår fejl-alarm
    if (transparentBg && transparentBg.checked) {
        const flat = document.createElement('canvas');
        flat.width = side;
        flat.height = side;
        const flatCtx = flat.getContext('2d');
        flatCtx.fillStyle = '#ffffff';
        flatCtx.fillRect(0, 0, side, side);
        flatCtx.drawImage(canvas, 0, 0);
        ctx = flatCtx;
    }

    const imageData = ctx.getImageData(0, 0, side, side);
    const code = jsQR(imageData.data, side, side, { inversionAttempts: 'attemptBoth' });
    return code ? code.data : null;
}

function updateScanStatus(expected) {
    if (!qrScanCanvas || typeof jsQR === 'undefined') {
        setScanStatus('', 'ok');
        return;
    }

    let decoded = null;
    try {
        decoded = decodeQRCanvas(qrScanCanvas);
    } catch (error) {
        console.error('Scan-kontrol fejlede:', error);
    }

    if (decoded === null) {
        setScanStatus(t('scan.fail'), 'warn');
    } else if (decoded !== expected) {
        setScanStatus(t('scan.mismatch'), 'warn');
    } else {
        setScanStatus(t('scan.ok'), 'ok');
    }
}

// QR-standarden kræver mindst fire modulers lys kant om koden. Uden den kant
// rammer koderne kanten af billedet, og det er der, scannerapps fejler oftest.
const QUIET_ZONE_MODULES = 4;

function moduleBounds(index, scale) {
    const start = Math.round(index * scale);
    const end = Math.round((index + 1) * scale);
    return { start, size: end - start };
}

// Recognize the 5x5 alignment pattern in the matrix without copying version tables.
function alignmentPatternCells(qr) {
    const cells = qr.getModuleCount();
    const solid = new Set();
    for (let y = 2; y < cells - 2; y++) {
        for (let x = 2; x < cells - 2; x++) {
            let matches = true;
            for (let dy = -2; dy <= 2 && matches; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    const dark = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
                    if (qr.isDark(y + dy, x + dx) !== dark) { matches = false; break; }
                }
            }
            if (matches) {
                for (let dy = -2; dy <= 2; dy++) {
                    for (let dx = -2; dx <= 2; dx++) solid.add((y + dy) * cells + x + dx);
                }
            }
        }
    }
    return solid;
}

// Is the module part of a locator or alignment pattern? They stay solid in every
// style, so scanners can find codes with dots and rounded modules.
function solidCells(qr, style) {
    if (style !== 'dots' && style !== 'rounded') return () => true;
    const cells = qr.getModuleCount();
    const alignment = alignmentPatternCells(qr);
    return (x, y) => (x < 7 && y < 7) || (x >= cells - 7 && y < 7) || (x < 7 && y >= cells - 7) || alignment.has(y * cells + x);
}

function drawCanvas(qr, size, canvas, style = 'square') {
    const cells = qr.getModuleCount();
    // Kanten tæller med i størrelsen, så en kode aldrig fylder mere end preview
    const scale = size / (cells + QUIET_ZONE_MODULES * 2);

    // Set dimensions only if not already set (CTA may extend height)
    if (!canvas.width || canvas.width < size) canvas.width = size;
    if (!canvas.height || canvas.height < size) canvas.height = size;

    const ctx = canvas.getContext('2d');

    // Fyld baggrund (hele canvas inkl. CTA-område)
    if (!transparentBg.checked) {
        ctx.fillStyle = bgColor.value;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    // Tegn QR-kode baseret på stil
    ctx.fillStyle = qrColor.value;
    const solid = solidCells(qr, style);

    for (let y = 0; y < cells; y++) {
        for (let x = 0; x < cells; x++) {
            if (qr.isDark(y, x)) {
                const column = moduleBounds(x + QUIET_ZONE_MODULES, scale);
                const row = moduleBounds(y + QUIET_ZONE_MODULES, scale);
                const px = column.start;
                const py = row.start;
                const width = column.size;
                const height = row.size;

                if (solid(x, y)) {
                    ctx.fillRect(px, py, width, height);
                } else if (style === 'dots') {
                    // Tegn cirkler
                    ctx.beginPath();
                    ctx.arc(px + width/2, py + height/2, Math.min(width, height)/2, 0, 2 * Math.PI);
                    ctx.fill();
                } else if (style === 'rounded') {
                    // Tegn afrundede firkanter
                    const radius = Math.min(width, height) * 0.3;
                    ctx.beginPath();
                    if (typeof ctx.roundRect === 'function') {
                        ctx.roundRect(px, py, width, height, radius);
                    } else {
                        ctx.rect(px, py, width, height);
                    }
                    ctx.fill();
                } else {
                    // Standard firkanter
                    ctx.fillRect(px, py, width, height);
                }
            }
        }
    }
}

function escapeXml(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The code as SVG in module units. `extras` can hold a logo, a text below the
// code and fixed colours instead of the chosen ones.
function toSvgString(qr, border, style = 'square', extras = {}) {
    const cells = qr.getModuleCount();
    const size = cells + border * 2;
    const height = extras.caption ? size * 1.1 : size;
    const fg = extras.fg || qrColor.value;
    const num = value => String(Math.round(value * 1000) / 1000);
    const solid = solidCells(qr, style);
    const parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">',
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" viewBox="0 0 ${size} ${num(height)}" stroke="none">`
    ];
    if (extras.bg || !transparentBg.checked) {
        parts.push(`<rect width="100%" height="100%" fill="${extras.bg || bgColor.value}"/>`);
    }

    let path = '';
    for (let y = 0; y < cells; y++) {
        for (let x = 0; x < cells; x++) {
            if (!qr.isDark(y, x)) continue;
            const px = x + border;
            const py = y + border;
            if (solid(x, y)) path += `M${px},${py}h1v1h-1z`;
            else if (style === 'dots') parts.push(`<circle cx="${px + 0.5}" cy="${py + 0.5}" r="0.5" fill="${fg}"/>`);
            else parts.push(`<rect x="${px}" y="${py}" width="1" height="1" rx="0.3" fill="${fg}"/>`);
        }
    }
    parts.push(`<path d="${path}" fill="${fg}"/>`);

    if (extras.logo) {
        const { image, plate } = logoBox(size, ...logoSize());
        const box = r => `x="${num(r.x)}" y="${num(r.y)}" width="${num(r.w)}" height="${num(r.h)}"`;
        parts.push(`<rect ${box(plate)} rx="${num(plate.r)}" fill="#ffffff"/>`);
        parts.push(`<image ${box(image)} preserveAspectRatio="none" xlink:href="${logoDataUrl()}"/>`);
    }
    if (extras.caption) {
        const fontSize = size * captionFontShare(extras.caption);
        parts.push(`<text x="${size / 2}" y="${num(size * 1.05 + fontSize * 0.35)}" text-anchor="middle" font-family="${CAPTION_FONT}" font-weight="bold" font-size="${num(fontSize)}" fill="${fg}">${escapeXml(extras.caption)}</text>`);
    }
    parts.push('</svg>');
    return parts.join('\n');
}

// ===========================================
// Download, copy, share and print
// ===========================================

if (downloadBtn) downloadBtn.addEventListener('click', downloadQRCode);

function canvasBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error(t('toast.blobError')))), type, quality);
    });
}

// The canvas for the file: the print size at 300 dpi, or the chosen pixel size
function exportCanvas(mm) {
    return mm ? renderPrintCanvas(mm) : currentQRCanvas || renderQRCanvas(lastQR, parseInt(qrSize.value));
}

// JPG has no transparency, so a transparent code is laid on white
function flatten(canvas) {
    if (!transparentBg.checked) return canvas;
    const flat = document.createElement('canvas');
    flat.width = canvas.width;
    flat.height = canvas.height;
    const ctx = flat.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(canvas, 0, 0);
    return flat;
}

async function codeFile(format, mm) {
    switch (format) {
        case 'svg':
            return new Blob([codeSvg(lastQR)], { type: 'image/svg+xml;charset=utf-8' });
        case 'pdf':
            // The text below the code uses a system font, so that PDF holds an image
            if (captionText()) return canvasToPdfBlob(flatten(exportCanvas(mm)), mm);
            return buildQRVectorPDF(lastQR, mm, qrStyle.value, await logoJpegForPdf());
        case 'jpg':
            return canvasBlob(flatten(exportCanvas(mm)), 'image/jpeg', 0.95);
        case 'webp': {
            const blob = await canvasBlob(exportCanvas(mm), 'image/webp', 0.95);
            // Browsers without WebP hand back a PNG
            if (blob.type && blob.type !== 'image/webp') throw new Error(t('toast.webpUnsupported'));
            return blob;
        }
        default:
            return canvasBlob(exportCanvas(mm), 'image/png');
    }
}

async function downloadQRCode() {
    if (!generateQRCode()) return;
    const format = fileFormat.value || 'png';
    const mm = parsePrintSizeMm();
    try {
        const blob = await codeFile(format, mm);
        downloadBlob(blob, `qr-code-${Date.now()}.${format}`);
        rememberCode();
        // Only the raster files have a resolution
        const raster = mm && !['svg', 'pdf'].includes(format);
        showToast(raster ? t('toast.printDownloaded', { mm }) : t('toast.downloaded'), 'success');
    } catch (error) {
        console.error('Download failed:', error);
        showToast(t('toast.downloadError') + error.message, 'error');
    }
}

// The history gets a code when it is used, not on every keystroke
function rememberCode() {
    const [latest] = getHistory();
    if (latest && latest.type === currentTab && latest.text === lastText.substring(0, 200)) return;
    saveToHistory(lastText, currentTab);
}

if (copyBtn) copyBtn.addEventListener('click', copyQRCode);

async function copyQRCode() {
    if (!generateQRCode()) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        showToast(t('toast.copyUnsupported'), 'error');
        return;
    }
    try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': await canvasBlob(exportCanvas(null), 'image/png') })]);
        rememberCode();
        showToast(t('toast.copied'), 'success');
    } catch (error) {
        console.error('Copy failed:', error);
        showToast(t('toast.copyError'), 'error');
    }
}

if (shareBtn) shareBtn.addEventListener('click', shareQRCode);

async function shareQRCode() {
    if (!generateQRCode()) return;
    if (!navigator.share) {
        showToast(t('toast.shareUnsupported'), 'info');
        return;
    }
    try {
        const file = new File([await canvasBlob(exportCanvas(null), 'image/png')], t('share.filename'), { type: 'image/png' });
        if (navigator.canShare && !navigator.canShare({ files: [file] })) {
            showToast(t('toast.shareImageUnsupported'), 'info');
            return;
        }
        await navigator.share({ title: t('share.title'), files: [file] });
        rememberCode();
        showToast(t('toast.shared'), 'success');
    } catch (error) {
        // The visitor closed the share sheet
        if (error.name === 'AbortError') return;
        console.error('Share failed:', error);
        showToast(t('toast.shareError'), 'error');
    }
}

if (printBtn) {
    printBtn.addEventListener('click', () => {
        if (!generateQRCode()) return;
        rememberCode();
        window.print();
    });
}

// With a finished code only the code is printed, as vector and in the chosen
// size. Without one the page prints as text (see @media print in style.css).
window.addEventListener('beforeprint', () => {
    if (!lastQR) return;
    qrPreview.innerHTML = codeSvg(lastQR);
    document.documentElement.setAttribute('data-print-code', '');
    document.documentElement.style.setProperty('--print-width', `${parsePrintSizeMm() || 80}mm`);
});
window.addEventListener('afterprint', () => {
    if (!document.documentElement.hasAttribute('data-print-code')) return;
    document.documentElement.removeAttribute('data-print-code');
    drawCode();
});

// ===========================================
// The three shapes side by side
// ===========================================

const compareGrid = document.getElementById('compareGrid');
wirePanel(compareBtn, () => redrawCompare());

function redrawCompare() {
    if (!compareGrid || !compareBtn || compareBtn.getAttribute('aria-expanded') !== 'true') return;
    const qr = lastQR || encodeQR(EXAMPLE_TEXT);
    compareGrid.innerHTML = '';
    ['square', 'rounded', 'dots'].forEach(style => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        drawCanvas(qr, 256, canvas, style);
        const item = document.createElement('div');
        item.className = 'compare-item';
        const label = document.createElement('div');
        label.textContent = t(`style.${style}`);
        item.appendChild(canvas);
        item.appendChild(label);
        compareGrid.appendChild(item);
    });
}

// Build a minimal PDF with one JPEG image placed by `place` ({w,h,x,y})
// on a page of pageW × pageH points
function buildPDFDocument(jpegBytes, imgW, imgH, pageW, pageH, place) {
    const w = Math.round(place.w);
    const h = Math.round(place.h);
    const x = Math.round(place.x);
    const y = Math.round(place.y);

    const objs = [];
    const offsets = [];
    let pos = 0;

    function add(s) { const b = new TextEncoder().encode(s); objs.push(b); pos += b.length; return b; }
    function addObj(n, s) { offsets[n] = pos; return add(`${n} 0 obj\n${s}\nendobj\n`); }

    add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    addObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    addObj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    addObj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`);

    const stream = `q ${w} 0 0 ${h} ${x} ${y} cm /Im0 Do Q`;
    addObj(4, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);

    // Image object header (binary stream follows)
    const imgHead = `5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`;
    const imgTail = '\nendstream\nendobj\n';
    offsets[5] = pos;
    objs.push(new TextEncoder().encode(imgHead));
    pos += imgHead.length;
    objs.push(jpegBytes);
    pos += jpegBytes.length;
    objs.push(new TextEncoder().encode(imgTail));
    pos += imgTail.length;

    const xrefPos = pos;
    add(`xref\n0 6\n0000000000 65535 f \n`);
    for (let i = 1; i <= 5; i++) {
        add(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

    return new Blob(objs, { type: 'application/pdf' });
}

// Build a minimal PDF with a centered JPEG image on A4
function buildPDF(jpegBytes, imgW, imgH) {
    const pageW = 595.28, pageH = 841.89;
    const maxDim = 400;
    const scale = Math.min(maxDim / imgW, maxDim / imgH);
    const w = imgW * scale;
    const h = imgH * scale;
    return buildPDFDocument(jpegBytes, imgW, imgH, pageW, pageH, {
        w, h, x: (pageW - w) / 2, y: (pageH - h) / 2
    });
}

// Print-PDF: siden har præcis kodens bredde (mm), og en tekst under koden gør den højere
function buildPrintPDF(jpegBytes, imgW, imgH, mm) {
    const toPt = value => Math.round(((value * 72) / 25.4) * 100) / 100;
    const w = toPt(mm);
    const h = toPt(mm * (imgH / imgW));
    return buildPDFDocument(jpegBytes, imgW, imgH, w, h, { w, h, x: 0, y: 0 });
}

// ===========================================
// Vektor-PDF: koden tegnes direkte fra modulmatricen, ikke som JPEG
// ===========================================
// Indholdsstrømmen bruger y-ned-koordinater (siden vendes med én cm), og koden
// tegnes i modulenheder: ét kvadrat pr. modul, så filen forbliver lille.

const PT_PER_MM = 72 / 25.4;
const PDF_VECTOR_STYLES = ['square', 'rounded', 'dots'];
const A4_W_PT = 595.28;
const A4_H_PT = 841.89;
const PDF_A4_CODE_PT = 400;
// Helvetica-bredder (pr. 1000) for ASCII 32 til 126; bruges til at centrere etiketter
const HELVETICA_WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

function pdfNum(n, decimals = 3) {
    const f = Math.pow(10, decimals);
    const r = Math.round(n * f) / f;
    return String(r === 0 ? 0 : r);
}

// '#rrggbb' til PDF's "r g b" (0 til 1)
function pdfRgb(hex, fallback = '000000') {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    const v = m ? m[1] : fallback;
    return [0, 2, 4].map(i => pdfNum(parseInt(v.slice(i, i + 2), 16) / 255)).join(' ');
}

// Afrundet rektangel som fyldt sti (fire Bézier-hjørner); koordinater i aktuelt rum
function pdfRoundRectPath(x, y, w, h, r) {
    const k = r * 0.5523;
    const n = v => pdfNum(v);
    return [
        `${n(x + r)} ${n(y)} m`,
        `${n(x + w - r)} ${n(y)} l`,
        `${n(x + w - r + k)} ${n(y)} ${n(x + w)} ${n(y + r - k)} ${n(x + w)} ${n(y + r)} c`,
        `${n(x + w)} ${n(y + h - r)} l`,
        `${n(x + w)} ${n(y + h - r + k)} ${n(x + w - r + k)} ${n(y + h)} ${n(x + w - r)} ${n(y + h)} c`,
        `${n(x + r)} ${n(y + h)} l`,
        `${n(x + r - k)} ${n(y + h)} ${n(x)} ${n(y + h - r + k)} ${n(x)} ${n(y + h - r)} c`,
        `${n(x)} ${n(y + r)} l`,
        `${n(x)} ${n(y + r - k)} ${n(x + r - k)} ${n(y)} ${n(x + r)} ${n(y)} c h f`
    ].join('\n');
}

// Formen for ét modul (enhedskvadrat) i stilene prikker og afrundet. Ligger som
// ét genbrugt form-objekt, så filen ikke vokser med modulantallet.
function pdfModuleFormContent(style) {
    if (style === 'dots') {
        return '1 0.5 m\n1 0.776 0.776 1 0.5 1 c\n0.224 1 0 0.776 0 0.5 c\n0 0.224 0.224 0 0.5 0 c\n0.776 0 1 0.224 1 0.5 c\nh f';
    }
    if (style === 'rounded') {
        return pdfRoundRectPath(0, 0, 1, 1, 0.3);
    }
    return null;
}

// Selve kodens sti i modulenheder (kvadrat 0..cells+2*border). Standard slår
// sammenhængende mørke moduler i en række sammen til ét rektangel.
function pdfCodeBody(qr, style, border) {
    const cells = qr.getModuleCount();
    const solid = solidCells(qr, style);
    const isSolid = (x, y) => qr.isDark(y, x) && solid(x, y);
    const rects = [];
    const shapes = [];
    for (let y = 0; y < cells; y++) {
        let x = 0;
        while (x < cells) {
            if (!isSolid(x, y)) {
                if (qr.isDark(y, x)) shapes.push(`q 1 0 0 1 ${x + border} ${y + border} cm /M Do Q`);
                x++;
                continue;
            }
            let end = x;
            while (end < cells && isSolid(end, y)) end++;
            rects.push(`${x + border} ${y + border} ${end - x} 1 re`);
            x = end;
        }
    }
    if (rects.length) rects.push('f');
    return [...rects, ...shapes].join('\n');
}

// Koden (baggrund, moduler og evt. logo) med øverste venstre hjørne i (x, y) i et
// y-ned-rum og kantlængden `size`. `logo` er { w, h } for et JPEG som /Im0.
function pdfCodeOps(qr, style, x, y, size, logo) {
    const cells = qr.getModuleCount();
    const s = size / (cells + QUIET_ZONE_MODULES * 2);
    const ops = ['q'];
    if (!transparentBg.checked) {
        ops.push(`${pdfRgb(bgColor.value, 'ffffff')} rg`);
        ops.push(`${pdfNum(x, 4)} ${pdfNum(y, 4)} ${pdfNum(size, 4)} ${pdfNum(size, 4)} re f`);
    }
    ops.push('q');
    ops.push(`${pdfNum(s, 6)} 0 0 ${pdfNum(s, 6)} ${pdfNum(x, 4)} ${pdfNum(y, 4)} cm`);
    ops.push(`${pdfRgb(qrColor.value)} rg`);
    ops.push(pdfCodeBody(qr, style, QUIET_ZONE_MODULES));
    ops.push('Q');

    if (logo) {
        // Samme mål som rasterbanen: hvid afrundet plade og logoet i midten
        const { image, plate } = logoBox(size, logo.w, logo.h);
        ops.push('1 1 1 rg');
        ops.push(pdfRoundRectPath(x + plate.x, y + plate.y, plate.w, plate.h, plate.r));
        // Y-ned-rummet vender billedet, så vend det tilbage
        ops.push(`q ${pdfNum(image.w, 4)} 0 0 ${pdfNum(-image.h, 4)} ${pdfNum(x + image.x, 4)} ${pdfNum(y + image.y + image.h, 4)} cm /Im0 Do Q`);
    }
    ops.push('Q');
    return ops.join('\n');
}

// Samler en PDF fra færdige sider. pages: [{ content, image: { bytes, w, h } | null }].
// Siden vendes til y-ned med en cm, så indholdet kan bruge skærmkoordinater.
function buildVectorPDF(pages, pageW, pageH, moduleForm) {
    const enc = new TextEncoder();
    const bodies = [];
    const addObj = chunks => { bodies.push(chunks); return bodies.length; };
    const streamObj = (dict, data) => {
        const bytes = typeof data === 'string' ? enc.encode(data) : data;
        return [`<< ${dict} /Length ${bytes.length} >>\nstream\n`, bytes, '\nendstream'];
    };

    addObj(['<< /Type /Catalog /Pages 2 0 R >>']);
    addObj(['']); // Pages, udfyldes nedenfor
    const fontId = addObj(['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']);
    const formId = moduleForm
        ? addObj(streamObj('/Type /XObject /Subtype /Form /BBox [0 0 1 1]', moduleForm))
        : 0;

    const kids = [];
    pages.forEach(page => {
        const pageId = bodies.length + 1;
        const contentsId = pageId + 1;
        const imageId = page.image ? pageId + 2 : 0;
        kids.push(`${pageId} 0 R`);
        const xobjects = [];
        if (imageId) xobjects.push(`/Im0 ${imageId} 0 R`);
        if (formId) xobjects.push(`/M ${formId} 0 R`);
        const resources = `/Font << /F1 ${fontId} 0 R >> /XObject << ${xobjects.join(' ')} >>`;
        addObj([`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNum(pageW, 2)} ${pdfNum(pageH, 2)}] /Contents ${contentsId} 0 R /Resources << ${resources} >> >>`]);
        addObj(streamObj('', `1 0 0 -1 0 ${pdfNum(pageH, 2)} cm\n${page.content}`));
        if (imageId) {
            addObj(streamObj(`/Type /XObject /Subtype /Image /Width ${page.image.w} /Height ${page.image.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, page.image.bytes));
        }
    });
    bodies[1] = [`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`];

    const parts = [Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2D, 0x31, 0x2E, 0x34, 0x0A, 0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A])];
    let pos = parts[0].length;
    const offsets = [];
    const push = chunk => {
        const b = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
        parts.push(b);
        pos += b.length;
    };
    bodies.forEach((chunks, i) => {
        offsets.push(pos);
        push(`${i + 1} 0 obj\n`);
        chunks.forEach(push);
        push('\nendobj\n');
    });
    const xrefPos = pos;
    push(`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`);
    offsets.forEach(o => push(`${String(o).padStart(10, '0')} 00000 n \n`));
    push(`trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
}

// Vektor-PDF for én kode: i printstørrelsen hvis den er sat (siden er koden),
// ellers centreret på A4 som rasterbanen. `logo` er { bytes, w, h } eller null.
function buildQRVectorPDF(qr, mm, style, logo) {
    let pageW, pageH, x, y, size;
    if (mm) {
        pageW = pageH = size = Math.round(mm * PT_PER_MM * 100) / 100;
        x = y = 0;
    } else {
        pageW = A4_W_PT;
        pageH = A4_H_PT;
        size = PDF_A4_CODE_PT;
        x = (pageW - size) / 2;
        y = (pageH - size) / 2;
    }
    const content = pdfCodeOps(qr, style, x, y, size, logo);
    return buildVectorPDF([{ content, image: logo || null }], pageW, pageH, pdfModuleFormContent(style));
}

// Logoet som JPEG til PDF'en: tegnes på hvid (som pladen bag det i koden), så
// gennemsigtighed bliver hvid og ingen alfakanal behøves. Null uden logo.
function logoJpegForPdf() {
    if (!currentLogoImage) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        const max = 512;
        const nw = currentLogoImage.naturalWidth || currentLogoImage.width || max;
        const nh = currentLogoImage.naturalHeight || currentLogoImage.height || max;
        const k = Math.min(1, max / Math.max(nw, nh));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(nw * k));
        canvas.height = Math.max(1, Math.round(nh * k));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(currentLogoImage, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(blob => {
            if (!blob) { reject(new Error('Could not read the logo.')); return; }
            blob.arrayBuffer()
                .then(buf => resolve({ bytes: new Uint8Array(buf), w: canvas.width, h: canvas.height }))
                .catch(reject);
        }, 'image/jpeg', 0.92);
    });
}

// Etiket under en kode: kun tegn i WinAnsi/Latin-1 kan skrives med Helvetica
function pdfLabelHex(text) {
    let hex = '';
    let width = 0;
    for (const ch of text) {
        let code = ch.codePointAt(0);
        if (code === 0x2026) code = 0x85; // … i WinAnsi
        else if (code < 32 || (code > 126 && code < 160) || code > 255) code = 63; // ?
        hex += code.toString(16).padStart(2, '0');
        width += code <= 126 ? HELVETICA_WIDTHS[code - 32] : 556;
    }
    return { hex, width };
}

// Én A4-side med op til `perPage` vektorkoder i gitteret og tekst under hver.
// Rummet er arkets 300 dpi-pixels (SHEET_W x SHEET_H), skaleret til A4.
function buildBatchSheetVectorContent(lines, style, ecLevel, layout) {
    const { cols, cell, gap, margin, labelH, perPage } = layout || sheetLayout(lines.length);
    const k = A4_W_PT / SHEET_W;
    const ops = [`${pdfNum(k, 6)} 0 0 ${pdfNum(k, 6)} 0 0 cm`];
    const used = Math.min(lines.length, perPage);
    for (let i = 0; i < used; i++) {
        const text = lines[i];
        const x = margin + (i % cols) * (cell + gap);
        const y = margin + Math.floor(i / cols) * (cell + labelH + gap);

        const qr = qrcode(0, ecLevel);
        qr.addData(text);
        qr.make();
        ops.push(pdfCodeOps(qr, style, x, y, cell, null));

        const label = text.length > 34 ? text.slice(0, 33) + '…' : text;
        const fontSize = Math.round(labelH * 0.36);
        const { hex, width } = pdfLabelHex(label);
        const tx = x + cell / 2 - (width / 1000) * fontSize / 2;
        const ty = y + cell + labelH * 0.72;
        ops.push(`0 0 0 rg BT /F1 ${fontSize} Tf 1 0 0 -1 ${pdfNum(tx, 2)} ${pdfNum(ty, 2)} Tm <${hex}> Tj ET`);
    }
    return ops.join('\n');
}

// Print-ark som vektor-PDF, en A4-side pr. ark
function buildBatchSheetVectorPDF(lines, style, ecLevel) {
    const layout = sheetLayout(lines.length);
    const pages = sheetPages(lines).map(page => ({
        content: buildBatchSheetVectorContent(page, style, ecLevel, layout),
        image: null
    }));
    return buildVectorPDF(pages, A4_W_PT, A4_H_PT, pdfModuleFormContent(style));
}

// Hjælpefunktion til at downloade blob
function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    // Safari needs a moment to start the download
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Batch generation
const batchPreviewBtn = document.getElementById('batchPreviewBtn');
const batchProgress = document.getElementById('batchProgress');
const batchProgressFill = document.getElementById('batchProgressFill');
const batchProgressText = document.getElementById('batchProgressText');
const batchPreviewGrid = document.getElementById('batchPreviewGrid');

function getBatchLines() {
    if (!batchInput) return [];
    return batchInput.value.trim().split('\n').filter(line => line.trim());
}

function updateBatchProgress(current, total) {
    if (!batchProgress) return;
    batchProgress.hidden = false;
    const pct = Math.round((current / total) * 100);
    if (batchProgressFill) batchProgressFill.style.width = pct + '%';
    if (batchProgressText) batchProgressText.textContent = `${current}/${total}`;
}

function hideBatchProgress() {
    if (batchProgress) batchProgress.hidden = true;
    if (batchProgressFill) batchProgressFill.style.width = '0%';
}

// What the batch ZIP gets for a format. PDF must become a real PDF file, not
// PNG bytes with a .pdf name.
function batchOutput(format) {
    if (format === 'svg') return { ext: 'svg', mime: 'image/svg+xml' };
    if (format === 'pdf') return { ext: 'pdf', mime: 'application/pdf' };
    return { ext: format, mime: `image/${format === 'jpg' ? 'jpeg' : format}` };
}

// Canvas to a print-ready PDF — at the print size when the user has set one,
// otherwise centred on A4. Same builder as the single-code download.
async function canvasToPdfBlob(canvas, mm) {
    const jpeg = await new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
            if (!blob) {
                reject(new Error('Could not read the canvas.'));
                return;
            }
            blob.arrayBuffer()
                .then(buf => resolve(new Uint8Array(buf)))
                .catch(reject);
        }, 'image/jpeg', 0.95);
    });

    return mm
        ? buildPrintPDF(jpeg, canvas.width, canvas.height, mm)
        : buildPDF(jpeg, canvas.width, canvas.height);
}

// --- Print sheet: several QR codes laid out in a grid on one A4 page ---
// A4 at 300 dpi (210 × 297 mm). The canvas is the page the user prints.
const SHEET_W = 2480;
const SHEET_H = 3508;
const SHEET_MARGIN = 80;
const SHEET_GAP = 40;
const SHEET_LABEL_H = 90;

// Pure layout: how many columns/rows a given number of codes gets on one A4
// page, and how large each square cell is. Columns grow with the count so a
// few codes are big and many codes still fit.
function sheetLayout(count) {
    const cols = count <= 4 ? 2 : count <= 9 ? 3 : count <= 16 ? 4 : count <= 25 ? 5 : 6;
    const cell = Math.floor((SHEET_W - 2 * SHEET_MARGIN - (cols - 1) * SHEET_GAP) / cols);
    const rows = Math.max(1, Math.floor((SHEET_H - 2 * SHEET_MARGIN + SHEET_GAP) / (cell + SHEET_LABEL_H + SHEET_GAP)));
    return { cols, rows, perPage: cols * rows, cell, gap: SHEET_GAP, margin: SHEET_MARGIN, labelH: SHEET_LABEL_H };
}

// Split a batch into A4 pages. The layout is picked from the whole batch so
// every page gets the same grid, and no page holds more codes than fit.
function sheetPages(lines) {
    const { perPage } = sheetLayout(lines.length);
    const pages = [];
    for (let i = 0; i < lines.length; i += perPage) {
        pages.push(lines.slice(i, i + perPage));
    }
    return pages;
}

// The library throws a plain string when a line does not fit in the largest code
function batchErrorText(error) {
    return t('batch.error') + (error.message || t('state.tooLong'));
}

// Preview batch QR codes
if (batchPreviewBtn && batchInput) {
    batchPreviewBtn.addEventListener('click', () => {
        const lines = getBatchLines();
        if (lines.length === 0) {
            showToast(t('batch.enterText'), 'error');
            return;
        }
        if (lines.length > 100) {
            showToast(t('batch.max100'), 'error');
            return;
        }

        const style = qrStyle.value;
        if (batchPreviewGrid) batchPreviewGrid.innerHTML = '';

        let codes;
        try {
            codes = lines.map(encodeQR);
        } catch (error) {
            showToast(batchErrorText(error), 'error');
            return;
        }

        lines.forEach((text, i) => {
            const qr = codes[i];
            const item = document.createElement('div');
            item.className = 'batch-preview-item';
            item.title = text;

            const previewCanvas = document.createElement('canvas');
            previewCanvas.width = previewCanvas.height = 256;
            drawCanvas(qr, 256, previewCanvas, style);
            item.appendChild(previewCanvas);

            const label = document.createElement('div');
            label.className = 'batch-preview-label';
            label.textContent = `${i + 1}. ${text.length > 20 ? text.substring(0, 20) + '...' : text}`;
            item.appendChild(label);

            if (batchPreviewGrid) batchPreviewGrid.appendChild(item);
        });

        showToast(t('batch.preview', { n: lines.length }), 'success');
    });
}

// Generate batch with progress bar
if (batchGenerateBtn && batchInput) {
    batchGenerateBtn.addEventListener('click', async () => {
        const lines = getBatchLines();

        if (lines.length === 0) {
            showToast(t('batch.enterText'), 'error');
            return;
        }

        if (lines.length > 100) {
            showToast(t('batch.max100'), 'error');
            return;
        }

        const originalText = batchGenerateBtn.textContent;
        batchGenerateBtn.disabled = true;
        if (typeof JSZip === 'undefined') {
            batchGenerateBtn.textContent = t('batch.loadingZip');
            const zipLoaded = await loadJSZip();
            if (!zipLoaded) {
                batchGenerateBtn.textContent = originalText;
                batchGenerateBtn.disabled = false;
                showToast(t('batch.jszipMissing'), 'error');
                return;
            }
        }
        batchGenerateBtn.textContent = t('batch.generating');

        try {
            const zip = new JSZip();
            const format = fileFormat.value;
            const ecLevel = errorCorrection.value;
            const style = qrStyle.value;
            const size = parseInt(qrSize.value);
            const mm = format === 'pdf' ? parsePrintSizeMm() : null;
            // At 300 dpi once a print size is chosen, otherwise the picked pixel size
            const renderSize = mm ? mmToPixels(mm) : size;

            for (let i = 0; i < lines.length; i++) {
                const text = lines[i];
                const qr = qrcode(0, ecLevel);
                qr.addData(text);
                qr.make();

                if (format === 'svg') {
                    const svg = toSvgString(qr, QUIET_ZONE_MODULES, style);
                    zip.file(`qr-${i + 1}.svg`, svg);
                } else if (format === 'pdf' && PDF_VECTOR_STYLES.includes(style)) {
                    zip.file(`qr-${i + 1}.pdf`, buildQRVectorPDF(qr, mm, style, null));
                } else if (format === 'pdf') {
                    const canvas = document.createElement('canvas');
                    drawCanvas(qr, renderSize, canvas, style);
                    zip.file(`qr-${i + 1}.pdf`, await canvasToPdfBlob(canvas, mm));
                } else {
                    const canvas = document.createElement('canvas');
                    drawCanvas(qr, renderSize, canvas, style);
                    const { ext, mime } = batchOutput(format);
                    const blob = await new Promise(resolve => {
                        canvas.toBlob(resolve, mime, 0.95);
                    });
                    zip.file(`qr-${i + 1}.${ext}`, blob);
                }

                updateBatchProgress(i + 1, lines.length);
            }

            const zipBlob = await zip.generateAsync({ type: 'blob' });
            downloadBlob(zipBlob, `qr-codes-${Date.now()}.zip`);

            showToast(t('batch.downloaded', { n: lines.length }), 'success');
            batchGenerateBtn.textContent = originalText;
            batchGenerateBtn.disabled = false;
            hideBatchProgress();

        } catch (error) {
            console.error('Fejl ved batch generering:', error);
            showToast(batchErrorText(error), 'error');
            batchGenerateBtn.textContent = originalText;
            batchGenerateBtn.disabled = false;
            hideBatchProgress();
        }
    });
}

// Download all batch codes as printable A4 sheets (one PDF, a page per sheet)
if (batchSheetBtn && batchInput) {
    batchSheetBtn.addEventListener('click', async () => {
        const lines = getBatchLines();
        if (lines.length === 0) {
            showToast(t('batch.enterText'), 'error');
            return;
        }
        if (lines.length > 100) {
            showToast(t('batch.max100'), 'error');
            return;
        }

        const originalText = batchSheetBtn.textContent;
        batchSheetBtn.textContent = t('batch.generating');
        batchSheetBtn.disabled = true;

        try {
            const style = qrStyle.value;
            const ecLevel = errorCorrection.value;

            // Vector PDF: the codes are drawn from the module matrix, so no
            // page-sized canvas is held in memory and the edges stay sharp.
            const pdf = buildBatchSheetVectorPDF(lines, style, ecLevel);
            const pageCount = sheetPages(lines).length;
            downloadBlob(pdf, `qr-print-ark-${Date.now()}.pdf`);
            showToast(t('batch.sheetDownloaded', { n: lines.length, pages: pageCount }), 'success');
        } catch (error) {
            console.error('Fejl ved print-ark:', error);
            showToast(batchErrorText(error), 'error');
        } finally {
            batchSheetBtn.textContent = originalText;
            batchSheetBtn.disabled = false;
        }
    });
}

// CSV Import for batch generation
// Splits CSV/TSV text into rows of cells. Handles quoted fields that contain
// the delimiter, escaped quotes ("") and line breaks inside quotes, a UTF-8
// BOM and CRLF line endings. Rows that are entirely empty are dropped.
function parseCsvRows(text, delimiter) {
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    const src = String(text).replace(/^\uFEFF/, '');
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (inQuotes) {
            if (ch === '"') {
                if (src[i + 1] === '"') { cell += '"'; i++; }
                else { inQuotes = false; }
            } else {
                cell += ch;
            }
        } else if (ch === '"' && cell === '') {
            inQuotes = true;
        } else if (ch === delimiter) {
            row.push(cell); cell = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && src[i + 1] === '\n') i++;
            row.push(cell); cell = '';
            rows.push(row); row = [];
        } else {
            cell += ch;
        }
    }
    row.push(cell);
    rows.push(row);
    return rows
        .map(r => r.map(c => c.trim()))
        .filter(r => r.some(c => c !== ''));
}

// Picks the delimiter used on the first line by counting occurrences outside
// quotes, so a value like "København, Danmark" does not split the row.
function detectCsvDelimiter(text) {
    const firstLine = String(text).replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] || '';
    let best = ',';
    let bestCount = 0;
    for (const d of [';', '\t', ',']) {
        let count = 0;
        let inQuotes = false;
        for (let i = 0; i < firstLine.length; i++) {
            const ch = firstLine[i];
            if (ch === '"') inQuotes = !inQuotes;
            else if (ch === d && !inQuotes) count++;
        }
        if (count > bestCount) { best = d; bestCount = count; }
    }
    return best;
}

const CSV_CONTENT_HEADERS = [
    'url', 'link', 'tekst', 'text', 'indhold', 'data', 'content', 'qr',
    'besked', 'message', 'value', 'vaerdi', 'værdi', 'adresse', 'address'
];

// Chooses which column holds the QR content. A recognised header name wins;
// otherwise the column with the most URLs (then the longest values) is used,
// so a typical "navn, url" export no longer encodes the name by mistake.
function selectCsvContentColumn(rows) {
    const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0);

    const headerKeys = rows[0].map(c => c.toLowerCase().replace(/[^a-zæøå]/g, ''));
    const hasHeader = headerKeys.some(k => CSV_CONTENT_HEADERS.includes(k));
    const dataRows = hasHeader ? rows.slice(1) : rows;

    if (hasHeader) {
        const headerIndex = headerKeys.findIndex(k => CSV_CONTENT_HEADERS.includes(k));
        if (headerIndex >= 0) return { index: headerIndex, hasHeader };
    }

    const isUrl = v => /^(https?:\/\/|www\.|mailto:|tel:|sms:|geo:|BEGIN:VCARD|\/\/)/i.test(v);
    let bestIndex = 0;
    let bestScore = -1;
    for (let c = 0; c < colCount; c++) {
        const vals = dataRows.map(r => r[c] || '').filter(v => v !== '');
        if (vals.length === 0) continue;
        const urlCount = vals.filter(isUrl).length;
        const avgLen = vals.reduce((s, v) => s + v.length, 0) / vals.length;
        const score = urlCount * 1000 + avgLen;
        if (score > bestScore) { bestScore = score; bestIndex = c; }
    }
    return { index: bestIndex, hasHeader };
}

// Turns CSV text into the list of values used to fill the batch textarea,
// together with which column was chosen (for the user-facing feedback).
function csvToBatchValues(text) {
    const delimiter = detectCsvDelimiter(text);
    const rows = parseCsvRows(text, delimiter);
    const columnCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (rows.length === 0) {
        return { values: [], contentIndex: 0, columnCount: 0, hasHeader: false };
    }
    const { index, hasHeader } = selectCsvContentColumn(rows);
    const dataRows = hasHeader ? rows.slice(1) : rows;
    const values = dataRows.map(r => (r[index] || '').trim()).filter(v => v !== '');
    return { values, contentIndex: index, columnCount, hasHeader };
}

const csvFileInput = document.getElementById('csvFileInput');
if (csvFileInput) {
    csvFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (ev) => {
            const text = ev.target.result;
            if (!text || !text.trim()) {
                showToast(t('csv.empty'), 'error');
                csvFileInput.value = '';
                return;
            }

            const result = csvToBatchValues(text);
            if (result.values.length === 0) {
                showToast(t('csv.noData'), 'error');
                csvFileInput.value = '';
                return;
            }

            const max = 100;
            const imported = result.values.slice(0, max);
            if (batchInput) {
                batchInput.value = imported.join('\n');
            }

            let message = t('csv.imported', { n: imported.length });
            if (result.columnCount > 1) {
                message += ' ' + t('csv.fromColumn', { col: result.contentIndex + 1, cols: result.columnCount });
            }
            if (result.values.length > max) {
                message += ' ' + t('csv.truncated', { max });
            }
            showToast(message, 'success');
            csvFileInput.value = '';
        };
        reader.readAsText(file, 'UTF-8');
    });
}

// History management
const historyControls = document.getElementById('historyControls');
const historySearch = document.getElementById('historySearch');
const historyFilter = document.getElementById('historyFilter');
const historyOptIn = document.getElementById('historyOptIn');
let historySavingEnabled = false;

if (historyOptIn) {
    historyOptIn.checked = false;
    historyOptIn.addEventListener('change', () => {
        historySavingEnabled = historyOptIn.checked;
    });
    window.addEventListener('pageshow', () => {
        historySavingEnabled = false;
        historyOptIn.checked = false;
    });
}

const typeLabels = {
    'text': t('type.text'),
    'wifi': t('type.wifi'),
    'vcard': t('type.vcard'),
    'email': t('type.email'),
    'sms': t('type.sms'),
    'calendar': t('type.calendar'),
    'geo': t('type.geo'),
    'payment': t('type.payment'),
    'social': t('type.social'),
    'app': t('type.app'),
    'phone': t('type.phone'),
    'review': t('type.review')
};

function saveToHistory(text, type) {
    if (!historySavingEnabled) return;

    const history = getHistory();
    const entry = {
        text: text.substring(0, 200),
        type: type,
        label: '',
        timestamp: Date.now()
    };

    // Add to beginning, keep max 20 non-favorite entries (favorites always kept)
    history.unshift(entry);
    const nonFavs = history.filter(e => !e.favorite);
    if (nonFavs.length > 20) {
        const oldest = nonFavs[nonFavs.length - 1];
        const idx = history.indexOf(oldest);
        if (idx !== -1) history.splice(idx, 1);
    }

    localStorage.setItem('qr-history', JSON.stringify(history));
    renderHistory();
}

function getHistory() {
    try {
        const stored = localStorage.getItem('qr-history');
        return stored ? JSON.parse(stored) : [];
    } catch {
        return [];
    }
}

function renderHistory() {
    const history = getHistory();
    const search = historySearch ? historySearch.value.toLowerCase() : '';
    const filter = historyFilter ? historyFilter.value : 'all';

    if (history.length === 0) {
        historyList.innerHTML = '<p class="history-empty">' + t('history.empty') + '</p>';
        clearHistory.hidden = true;
        if (historyControls) historyControls.hidden = true;
        return;
    }

    clearHistory.hidden = false;
    if (historyControls) historyControls.hidden = false;

    // Filter and search
    const filtered = history
        .map((entry, index) => ({ ...entry, type: entry.type || 'text', originalIndex: index }))
        .filter(entry => {
            if (filter === 'favorites' && !entry.favorite) return false;
            if (filter !== 'all' && filter !== 'favorites' && entry.type !== filter) return false;
            if (search) {
                const haystack = ((entry.label || '') + ' ' + entry.text + ' ' + (typeLabels[entry.type] || '')).toLowerCase();
                if (!haystack.includes(search)) return false;
            }
            return true;
        });

    historyList.innerHTML = '';

    if (filtered.length === 0) {
        historyList.innerHTML = '<p class="history-empty">' + t('history.noResults') + '</p>';
        return;
    }

    filtered.forEach((entry) => {
        const date = new Date(entry.timestamp);

        const item = document.createElement('div');
        item.className = 'history-item' + (entry.favorite ? ' history-item-favorite' : '');
        item.dataset.index = entry.originalIndex;

        const info = document.createElement('div');
        info.className = 'history-item-info';

        const textDiv = document.createElement('div');
        textDiv.className = 'history-item-text';

        // Type badge
        const badge = document.createElement('span');
        badge.className = 'history-type-badge';
        badge.textContent = typeLabels[entry.type] || entry.type;
        textDiv.appendChild(document.createTextNode(entry.text));
        textDiv.appendChild(badge);

        // Label (editable name)
        if (entry.label) {
            const labelDiv = document.createElement('div');
            labelDiv.className = 'history-item-label';
            labelDiv.textContent = entry.label;
            info.appendChild(textDiv);
            info.appendChild(labelDiv);
        } else {
            info.appendChild(textDiv);
        }

        const dateDiv = document.createElement('div');
        dateDiv.className = 'history-item-date';
        dateDiv.textContent = date.toLocaleString(t('history.dateLocale'));
        info.appendChild(dateDiv);

        const actions = document.createElement('div');
        actions.className = 'history-item-actions';

        // Favorite toggle
        const favBtn = document.createElement('button');
        favBtn.type = 'button';
        favBtn.className = 'btn-history-action';
        favBtn.title = entry.favorite ? t('aria.removeFavTitle') : t('aria.addFavTitle');
        favBtn.innerHTML = entry.favorite
            ? '<svg class="icon" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>'
            : '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>';
        favBtn.setAttribute('aria-label', entry.favorite ? t('aria.removeFav') : t('aria.addFav'));
        favBtn.addEventListener('click', () => toggleFavorite(entry.originalIndex));

        // Rename button
        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'btn-history-action';
        renameBtn.title = t('aria.renameTitle');
        renameBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
        renameBtn.setAttribute('aria-label', t('aria.rename'));
        renameBtn.addEventListener('click', () => renameHistoryEntry(entry.originalIndex));

        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'btn-history-action';
        loadBtn.title = t('aria.reloadTitle');
        loadBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
        loadBtn.setAttribute('aria-label', t('aria.reload'));
        loadBtn.addEventListener('click', () => loadFromHistory(entry.originalIndex));

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn-history-action';
        deleteBtn.title = t('aria.deleteTitle');
        deleteBtn.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
        deleteBtn.setAttribute('aria-label', t('aria.delete'));
        deleteBtn.addEventListener('click', () => deleteFromHistory(entry.originalIndex));

        actions.appendChild(favBtn);
        actions.appendChild(renameBtn);
        actions.appendChild(loadBtn);
        actions.appendChild(deleteBtn);

        item.appendChild(info);
        item.appendChild(actions);
        historyList.appendChild(item);
    });
}

function loadFromHistory(index) {
    const history = getHistory();
    const entry = history[index];

    if (!entry) return;

    // Only links, texts and places can be put back in the fields. The rest are
    // stored as finished content, so there the type opens with its fields.
    const targetTab = entry.type || 'text';
    if (targetTab === 'text') {
        qrText.value = entry.text;
    } else if (targetTab === 'geo') {
        const place = entry.text.match(/geo:(?:0,0\?q=)?([-\d.]+),([-\d.]+)/);
        if (place) {
            document.getElementById('geoLat').value = place[1];
            document.getElementById('geoLng').value = place[2];
        }
    }
    switchToTab(targetTab);
    tool.scrollIntoView({ block: 'start' });
}

// Saves and draws the list again. Focus stays on the same button in the same row
// of the shown list, or the last row when the entry was at the end. With no rows
// left it goes to the filter or search that hides the rest, or to the opt-in.
function updateHistory(history, index, button) {
    const position = [...historyList.children].findIndex(row => row.dataset.index === String(index));
    localStorage.setItem('qr-history', JSON.stringify(history));
    renderHistory();
    const rows = historyList.querySelectorAll('.history-item');
    const row = rows[Math.min(position, rows.length - 1)];
    const control = history.length === 0 ? historyOptIn : historyFilter.value !== 'all' ? historyFilter : historySearch;
    (row ? row.querySelectorAll('button')[button] : control).focus();
}

function toggleFavorite(index) {
    const history = getHistory();
    const entry = history[index];
    if (!entry) return;
    entry.favorite = !entry.favorite;
    updateHistory(history, index, 0);
    showToast(entry.favorite ? t('history.addedFav') : t('history.removedFav'), 'success');
}

function deleteFromHistory(index) {
    const history = getHistory();
    history.splice(index, 1);
    updateHistory(history, index, 3);
}

function renameHistoryEntry(index) {
    const history = getHistory();
    const entry = history[index];
    if (!entry) return;
    const name = prompt(t('history.rename'), entry.label || '');
    if (name === null) return; // Cancelled
    entry.label = name.trim();
    updateHistory(history, index, 1);
}

// Search and filter listeners
if (historySearch) {
    let historySearchTimer;
    historySearch.addEventListener('input', () => {
        clearTimeout(historySearchTimer);
        historySearchTimer = setTimeout(renderHistory, 200);
    });
}
if (historyFilter) {
    historyFilter.addEventListener('change', renderHistory);
}

// Clear history button (with null check)
if (clearHistory) {
    clearHistory.addEventListener('click', () => {
        if (confirm(t('history.confirmClear'))) {
            localStorage.removeItem('qr-history');
            renderHistory();
            historyOptIn.focus();
        }
    });
}

// Load history on page load (with null check)
if (historyList) {
    renderHistory();
}

// ===========================================
// Geo Location - Use my location button
// ===========================================
const geoLocateBtn = document.getElementById('geoLocateBtn');
if (geoLocateBtn) {
    geoLocateBtn.addEventListener('click', () => {
        if (!navigator.geolocation) {
            showToast(t('geo.unsupported'), 'error');
            return;
        }
        geoLocateBtn.disabled = true;
        geoLocateBtn.textContent = t('geo.fetching');
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                document.getElementById('geoLat').value = pos.coords.latitude.toFixed(6);
                document.getElementById('geoLng').value = pos.coords.longitude.toFixed(6);
                geoLocateBtn.disabled = false;
                geoLocateBtn.textContent = t('geo.useMyLocation');
                drawCode();
                showToast(t('geo.fetched'), 'success');
            },
            (err) => {
                geoLocateBtn.disabled = false;
                geoLocateBtn.textContent = t('geo.useMyLocation');
                const msgs = { 1: t('geo.denied'), 2: t('geo.unavailable'), 3: t('geo.timeout') };
                showToast(msgs[err.code] || t('geo.error'), 'error');
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
        );
    });
}

// ===========================================
// Social media URL preview
// ===========================================
const socialPlatform = document.getElementById('socialPlatform');
const socialUsername = document.getElementById('socialUsername');
const socialPreviewUrl = document.getElementById('socialPreviewUrl');

function updateSocialPreview() {
    if (!socialPlatform || !socialUsername || !socialPreviewUrl) return;
    const user = socialUsername.value.trim();
    if (!user) { socialPreviewUrl.textContent = ''; return; }
    if (socialPlatform.value === 'whatsapp') {
        const waDigits = user.replace(/\D/g, '');
        socialPreviewUrl.textContent = waDigits ? `wa.me/${waDigits}` : '';
        return;
    }
    const urls = {
        instagram: `instagram.com/${user}`,
        facebook: `facebook.com/${user}`,
        linkedin: `linkedin.com/in/${user}`,
        tiktok: `tiktok.com/@${user}`,
        youtube: `youtube.com/@${user}`,
        x: `x.com/${user}`,
        snapchat: `snapchat.com/add/${user}`,
        github: `github.com/${user}`
    };
    socialPreviewUrl.textContent = urls[socialPlatform.value] || '';
}

if (socialPlatform) socialPlatform.addEventListener('change', updateSocialPreview);
if (socialUsername) socialUsername.addEventListener('input', updateSocialPreview);

// ===========================================
// App store link preview
// ===========================================
const appPlatformSelect = document.getElementById('appPlatform');
const appIdInput = document.getElementById('appId');
const appPreviewUrl = document.getElementById('appPreviewUrl');

function updateAppPreview() {
    if (!appPlatformSelect || !appIdInput || !appPreviewUrl) return;
    const value = appIdInput.value.trim();
    if (!value) { appPreviewUrl.textContent = ''; return; }
    if (/^https?:\/\//i.test(value)) { appPreviewUrl.textContent = value; return; }
    if (appPlatformSelect.value === 'android') {
        appPreviewUrl.textContent = `play.google.com/store/apps/details?id=${value}`;
        return;
    }
    const digits = value.replace(/^id/i, '').replace(/\D/g, '');
    appPreviewUrl.textContent = digits ? `apps.apple.com/app/id${digits}` : '';
}

if (appPlatformSelect) appPlatformSelect.addEventListener('change', updateAppPreview);
if (appIdInput) appIdInput.addEventListener('input', updateAppPreview);

// ===========================================
// Phone number preview
// ===========================================
const phoneInput = document.getElementById('phoneNumber');
const phonePreview = document.getElementById('phonePreview');

function updatePhonePreview() {
    if (!phoneInput || !phonePreview) return;
    const value = phoneInput.value.trim();
    const digits = value.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '');
    phonePreview.textContent = digits ? `tel:${digits}` : '';
}

if (phoneInput) phoneInput.addEventListener('input', updatePhonePreview);

// ===========================================
// Google review link preview
// ===========================================
const reviewPlaceInput = document.getElementById('reviewPlaceId');
const reviewPreviewUrl = document.getElementById('reviewPreviewUrl');

function updateReviewPreview() {
    if (!reviewPlaceInput || !reviewPreviewUrl) return;
    const value = reviewPlaceInput.value.trim();
    if (!value) { reviewPreviewUrl.textContent = ''; return; }
    if (/^https?:\/\//i.test(value)) { reviewPreviewUrl.textContent = value; return; }
    const id = /^ChIJ[A-Za-z0-9_-]{5,}$/.test(value) ? value : '';
    reviewPreviewUrl.textContent = id
        ? `search.google.com/local/writereview?placeid=${id}`
        : '';
}

if (reviewPlaceInput) reviewPlaceInput.addEventListener('input', updateReviewPreview);

// ===========================================
// Payment service (PayPal or MobilePay)
// ===========================================
const paymentTypeSelect = document.getElementById('paymentType');

function showPaymentFields() {
    const paypal = paymentTypeSelect.value === 'paypal';
    document.getElementById('paypalFields').hidden = !paypal;
    document.getElementById('mobilepayFields').hidden = paypal;
}

if (paymentTypeSelect) {
    paymentTypeSelect.addEventListener('change', () => {
        showPaymentFields();
        clearAllErrors();
    });
}

// ===========================================
// The filled-in business card on the vCard page
// ===========================================

const VCARD_EXAMPLE = LANG === 'en'
    ? { firstName: 'Emma', lastName: 'Clark', org: 'Nordic Home ApS', title: 'Interior Consultant', phone: '+45 20 45 67 89', email: 'emma@nordichome.dk', website: 'https://nordichome.dk', address: 'Strandvejen 12, 2900 Hellerup' }
    : { firstName: 'Maria', lastName: 'Jensen', org: 'Nordisk Sofa A/S', title: 'Indretningsrådgiver', phone: '+45 20 45 67 89', email: 'maria@nordisksofa.dk', website: 'https://nordisksofa.dk', address: 'Strandvejen 12, 2900 Hellerup' };
const VCARD_FIELDS = { firstName: 'vcardFirstName', lastName: 'vcardLastName', org: 'vcardOrg', title: 'vcardTitle', phone: 'vcardPhone', email: 'vcardEmail', website: 'vcardWebsite', address: 'vcardAddress' };

const vcardExampleBtn = document.getElementById('vcardExampleBtn');
if (vcardExampleBtn) {
    vcardExampleBtn.addEventListener('click', () => {
        for (const [key, id] of Object.entries(VCARD_FIELDS)) document.getElementById(id).value = VCARD_EXAMPLE[key];
        clearAllErrors();
        drawCode();
        tool.scrollIntoView({ block: 'start' });
    });

    // A real code, so it can be scanned right away. Always black on white.
    const qr = qrcode(0, 'M');
    qr.addData(buildVCard(VCARD_EXAMPLE));
    qr.make();
    document.getElementById('vcardExampleQR').innerHTML = toSvgString(qr, QUIET_ZONE_MODULES, 'square', { fg: '#000000', bg: '#ffffff' });
}

// ===========================================
// Guided tour
// ===========================================

(() => {
    const tourButton = document.getElementById('tourBtn');
    if (!tourButton) return;
    tourButton.addEventListener('click', start);

    const steps = [
        { target: '.qr-type-tabs', text: t('onboard.step1') },
        { target: '.input-section', text: t('onboard.step2') },
        { target: '.preview-section', text: t('onboard.step3') }
    ];
    let overlay = null;
    let box = null;

    function start() {
        if (overlay) return;
        overlay = document.createElement('div');
        overlay.className = 'onboarding-overlay';
        overlay.addEventListener('click', stop);
        document.body.appendChild(overlay);

        box = document.createElement('div');
        box.className = 'onboarding-tooltip';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-label', t('onboard.ariaLabel'));
        document.body.appendChild(box);
        document.addEventListener('keydown', onKey);
        show(0);
    }

    function clearHighlight() {
        document.querySelectorAll('.onboarding-highlight').forEach(el => el.classList.remove('onboarding-highlight'));
    }

    function show(index) {
        clearHighlight();
        if (index >= steps.length) { stop(); return; }
        const target = document.querySelector(steps[index].target);
        if (!target || !target.getClientRects().length) { show(index + 1); return; }
        target.classList.add('onboarding-highlight');
        target.scrollIntoView({ block: 'center' });

        const last = index === steps.length - 1;
        box.innerHTML = `
            <p class="onboarding-step">${t('onboard.step', { n: index + 1, total: steps.length })}</p>
            <p class="onboarding-text" id="onboardingText">${steps[index].text}</p>
            <div class="onboarding-btns">
                <button type="button" class="btn btn-secondary onboarding-btn-skip">${t('onboard.skip')}</button>
                <button type="button" class="btn btn-secondary onboarding-btn-next" aria-describedby="onboardingText">${last ? t('onboard.done') : t('onboard.next')}</button>
            </div>`;
        const skip = box.querySelector('.onboarding-btn-skip');
        const next = box.querySelector('.onboarding-btn-next');
        skip.hidden = last;
        skip.addEventListener('click', stop);
        next.addEventListener('click', () => show(index + 1));
        place(target);
        next.focus();
    }

    // Below the target if there is room, otherwise above it, always on screen
    function place(target) {
        const rect = target.getBoundingClientRect();
        const size = box.getBoundingClientRect();
        const gap = 16;
        let top = rect.bottom + gap;
        if (top + size.height > window.innerHeight - gap) top = rect.top - size.height - gap;
        top = Math.max(gap, Math.min(top, window.innerHeight - size.height - gap));
        const left = Math.max(gap, Math.min(rect.left, window.innerWidth - size.width - gap));
        box.style.top = `${top}px`;
        box.style.left = `${left}px`;
    }

    function onKey(event) {
        if (event.key === 'Escape') { stop(); return; }
        if (event.key !== 'Tab') return;
        // Keep the focus on the two buttons
        const buttons = [...box.querySelectorAll('button')].filter(button => !button.hidden);
        const i = buttons.indexOf(document.activeElement);
        event.preventDefault();
        buttons[(i + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length].focus();
    }

    function stop() {
        try { localStorage.setItem('onboarding-done', '1'); } catch { /* storage is blocked */ }
        document.removeEventListener('keydown', onKey);
        clearHighlight();
        if (overlay) overlay.remove();
        if (box) box.remove();
        overlay = box = null;
        tourButton.focus();
    }
})();

// ===========================================
// Large view, shortcut list and shortcuts
// ===========================================

const lightbox = document.getElementById('qrLightbox');
const shortcutsDialog = document.getElementById('shortcutsOverlay');

[lightbox, shortcutsDialog].forEach(dialog => {
    if (!dialog) return;
    dialog.addEventListener('click', event => {
        if (event.target === dialog || event.target.closest('[data-close]')) dialog.close();
    });
});

function openLightbox() {
    if (!lightbox || !lastQR) return;
    lightbox.querySelector('.lightbox-content').innerHTML = codeSvg(lastQR);
    lightbox.showModal();
}

qrPreview.addEventListener('click', openLightbox);
qrPreview.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    openLightbox();
});

const shortcutsBtn = document.getElementById('shortcutsBtn');
if (shortcutsBtn) shortcutsBtn.addEventListener('click', () => shortcutsDialog.showModal());

// WCAG 2.1.4: single keys can be turned off, for speech input and stray keys.
// The choice lasts until the next page: the cookie policy lists all that is stored.
const shortcutsEnabled = document.getElementById('shortcutsEnabled');

document.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (shortcutsEnabled && !shortcutsEnabled.checked) return;
    if (event.target.closest('input, textarea, select, [contenteditable], dialog, .onboarding-tooltip')) return;

    const key = event.key.toLowerCase();
    const actions = {
        '?': () => shortcutsDialog.showModal(),
        g: () => { if (generateQRCode()) qrPreview.focus(); },
        d: () => downloadBtn.click(),
        c: () => copyBtn.click(),
        t: () => document.getElementById('themeToggle').click()
    };
    const type = tabButtons.length && /^[1-9]$/.test(key) ? tabOrder[key - 1] : null;
    if (type) actions[key] = () => switchToTab(type);
    if (!actions[key]) return;
    event.preventDefault();
    actions[key]();
});

// ===========================================
// Start
// ===========================================

if (paymentTypeSelect) showPaymentFields();
window.addEventListener('hashchange', openFromHash);
// The browser may have restored what was typed before a reload
drawCode();
openFromHash();
