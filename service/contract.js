'use strict';

// What the Danish Consumer Contracts Act says a consumer must be told before the purchase
// (section 8) and again in writing after it (section 13). The account page and the first
// receipt show the same text, so the two cannot differ. docs/dynamic-codes.md has the sources.

const PRICE = {
    da: { month: '29 kr. pr. måned', year: '199 kr. pr. år', or: ' eller ', per: { month: 'pr. måned', year: 'pr. år' }, vat: 'inkl. moms' },
    en: { month: 'DKK 29 per month', year: 'DKK 199 per year', or: ' or ', per: { month: 'per month', year: 'per year' }, vat: 'including VAT' }
};

// Here and not in the environment: the act wants both in the contract, so no setting may be able to leave them out.
const ADDRESS = { da: 'Rørmaen 14, 5270 Odense N, telefon 32 33 13 13', en: 'Rørmaen 14, 5270 Odense N, Denmark, telephone +45 32 33 13 13' };

// The words the customer ticks. They are stored with the time (section 13, part 3).
const START_REQUEST = {
    da: 'Jeg beder om, at abonnementet begynder med det samme, før de 14 dages fortrydelsesfrist er gået. Fortryder jeg, kan jeg komme til at betale for de dage, der er gået. Når aftalen er helt opfyldt, har jeg ikke længere fortrydelsesret.',
    en: 'I ask for the subscription to begin at once, before the 14-day withdrawal period has ended. If I withdraw, I may have to pay for the days that have passed. Once the contract has been fully performed, I no longer have a right of withdrawal.'
};

const amountText = (minor, lang) => {
    const amount = minor % 100 ? (minor / 100).toFixed(2) : String(minor / 100);
    return lang === 'da' ? `${amount.replace('.', ',')} kr.` : `DKK ${amount}`;
};

// Sections of { heading, rows, paragraphs }. `paid` is the { plan, amount } of the first invoice, the amount in
// øre. Before the purchase there is none, and both prices are shown.
function contract({ lang, paid = null, config }) {
    const da = lang === 'da';
    const price = PRICE[lang];
    const seller = `Mahope, ${ADDRESS[lang]}, kontakt@mahope.dk`;
    const withdraw = `${config.baseUrl}/fortryd?lang=${lang}`;
    const prices = paid ? `${amountText(paid.amount, lang)} ${price.per[paid.plan]}` : `${price.month}${price.or}${price.year}`;
    return [{
        heading: da ? 'Aftalen' : 'The contract',
        rows: da ? [
            ['Du køber', `Abonnement på op til ${config.maxCodes} dynamiske QR-koder. Du kan skifte, hvor en trykt kode fører hen, og se antal scanninger pr. dag.`],
            ['Pris', `${prices} ${price.vat}. Der er ingen andre udgifter. Du beholder prisen, så længe abonnementet kører uden afbrydelse. Skifter du mellem måned og år, får du den pris, der gælder på det tidspunkt, og den beholder du derefter.`],
            ['Betaling', 'Med kort gennem Stripe, når du køber, og hver gang abonnementet fornyes.'],
            ['Løbetid', 'Abonnementet begynder, når du har betalt, og fornyes automatisk hver måned eller hvert år efter det, du vælger. Der er ingen binding. Du opsiger på din konto, og det gælder fra udløbet af den periode, du har betalt.'],
            ['Det kræver', 'En e-mail til at logge ind med og en almindelig browser. Den, der scanner, skal have internet.'],
            ['Sælger', `Mahope, CVR 39413892, ${ADDRESS.da}. Skriv til kontakt@mahope.dk.`],
            ['Fejl og klage', 'Købelovens regler om mangler kan finde anvendelse. Skriv først til kontakt@mahope.dk. Finder vi ikke en løsning, kan du klage til Mæglingsteamet for Forbrugerklager, Nævnenes Hus, Toldboden 2, 8800 Viborg, naevneneshus.dk. Nævnet afgør selv, om det kan behandle klagen, og har bl.a. beløbsgrænser.']
        ] : [
            ['You buy', `A subscription for up to ${config.maxCodes} dynamic QR codes. You can change where a printed code leads and see the number of scans per day.`],
            ['Price', `${prices} ${price.vat}. There are no other costs. You keep the price for as long as the subscription runs without a break. If you switch between month and year, you get the price at that time, and you keep it from then on.`],
            ['Payment', 'By card through Stripe, when you buy and each time the subscription renews.'],
            ['Duration', 'The subscription begins when you have paid and renews automatically every month or every year, depending on what you choose. There is no minimum period. You cancel in your account, and it takes effect at the end of the period you have paid for.'],
            ['You need', 'An email address to log in with and an ordinary browser. The person scanning needs internet access.'],
            ['Seller', `Mahope, Danish company number (CVR) 39413892, ${ADDRESS.en}. Write to kontakt@mahope.dk.`],
            ['Faults and complaints', 'The rules on faults in the Danish Sale of Goods Act may apply. Write to kontakt@mahope.dk first. If we do not find a solution, you can complain to Mæglingsteamet for Forbrugerklager, Nævnenes Hus, Toldboden 2, 8800 Viborg, Denmark, naevneneshus.dk. The board decides whether it can handle the complaint and has, among other things, limits on the price.']
        ]
    }, {
        // Annex 1 to the act, word for word, filled in for a service. That is what section 9 accepts as enough.
        // Act no. 723 of 2025 rewrote the part about withdrawing online, which Consolidated Act no. 1184 does not have.
        heading: da ? 'Fortrydelsesret' : 'Right of withdrawal',
        paragraphs: da ? [
            'De har ret til at træde tilbage fra denne aftale uden begrundelse inden for 14 dage.',
            'Fortrydelsesfristen udløber 14 dage efter den dag, hvor aftalen blev indgået.',
            `For at udøve fortrydelsesretten skal De meddele os (${seller}) Deres beslutning om at fortryde denne aftale i en utvetydig erklæring (f.eks. ved postbesørget brev eller e-mail). De kan benytte den vedhæftede standardfortrydelsesformular, men det er ikke obligatorisk.`,
            `De kan også udøve Deres fortrydelsesret online på ${withdraw}. Hvis De anvender denne onlinefunktion, sender vi Dem uden unødig forsinkelse en kvittering for modtagelse af fortrydelsen på et varigt medium (f.eks. pr. e-mail), herunder dens indhold og datoen og tidspunktet for indsendelse.`,
            'Fortrydelsesfristen er overholdt, hvis De sender Deres meddelelse om udøvelse af fortrydelsesretten, inden fortrydelsesfristen er udløbet.'
        ] : [
            'You have the right to withdraw from this contract within 14 days without giving any reason.',
            'The withdrawal period will expire after 14 days from the day of the conclusion of the contract.',
            `To exercise the right of withdrawal, you must inform us (${seller}) of your decision to withdraw from this contract by an unequivocal statement (e.g. a letter sent by post or email). You may use the attached model withdrawal form, but it is not obligatory.`,
            `You can also exercise your right of withdrawal online at ${withdraw}. If you use this online feature, we will send you an acknowledgement of receipt of the withdrawal on a durable medium (e.g. by email), including its content and the date and time of its submission, without undue delay.`,
            'To meet the withdrawal deadline, it is sufficient for you to send your communication concerning your exercise of the right of withdrawal before the withdrawal period has expired.'
        ]
    }, {
        heading: da ? 'Følger af fortrydelse' : 'Effects of withdrawal',
        paragraphs: da ? [
            'Hvis De udøver Deres fortrydelsesret i denne aftale, refunderer vi alle betalinger modtaget fra Dem, herunder leveringsomkostninger (dog ikke ekstra omkostninger som følge af Deres eget valg af en anden leveringsform end den billigste form for standardlevering, som vi tilbyder), uden unødig forsinkelse og under alle omstændigheder senest 14 dage fra den dato, hvor vi har modtaget meddelelse om Deres beslutning om at fortryde denne aftale. Vi gennemfører en sådan tilbagebetaling med samme betalingsmiddel, som De benyttede ved den oprindelige transaktion, medmindre De udtrykkeligt har indvilget i noget andet. Under alle omstændigheder pålægges De ingen former for gebyrer som følge af tilbagebetalingen.',
            'Hvis De ønsker, at levering af tjenesteydelser skal påbegyndes, inden fortrydelsesfristen er udløbet, skal De betale os et beløb, som står i forhold til omfanget af de ydelser, der er leveret indtil det tidspunkt, hvor De informerede os om Deres udøvelse af aftalens fortrydelsesret, sammenlignet med fuld opfyldelse af aftalen.'
        ] : [
            'If you withdraw from this contract, we shall reimburse to you all payments received from you, including the costs of delivery (with the exception of the supplementary costs resulting from your choice of a type of delivery other than the least expensive type of standard delivery offered by us), without undue delay and in any event not later than 14 days from the day on which we are informed about your decision to withdraw from this contract. We will carry out such reimbursement using the same means of payment as you used for the initial transaction, unless you have expressly agreed otherwise; in any event, you will not incur any fees as a result of such reimbursement.',
            'If you requested to begin the performance of services during the withdrawal period, you shall pay us an amount which is in proportion to what has been provided until you have communicated us your withdrawal from this contract, in comparison with the full coverage of the contract.'
        ]
    }, {
        // Annex 3.
        heading: da ? 'Standardfortrydelsesformular' : 'Model withdrawal form',
        paragraphs: da ? [
            '(denne formular udfyldes og returneres kun, hvis fortrydelsesretten gøres gældende)',
            `Til ${seller}:`,
            'Jeg meddeler herved, at jeg ønsker at gøre fortrydelsesretten gældende i forbindelse med min aftale om levering af følgende tjenesteydelse: abonnement på dynamiske QR-koder',
            'Bestilt den:', 'Forbrugerens navn:', 'Forbrugerens adresse:', 'Forbrugerens underskrift (kun hvis formularens indhold meddeles på papir):', 'Dato:'
        ] : [
            '(complete and return this form only if you wish to withdraw from the contract)',
            `To ${seller}:`,
            'I hereby give notice that I withdraw from my contract for the provision of the following service: subscription for dynamic QR codes',
            'Ordered on:', 'Name of consumer:', 'Address of consumer:', 'Signature of consumer (only if this form is notified on paper):', 'Date:'
        ]
    }];
}

module.exports = { START_REQUEST, contract };
