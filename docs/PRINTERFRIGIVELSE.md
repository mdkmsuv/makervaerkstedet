# Printertilmelding og frigivelse

## Generisk lærerflow

Lærerens printer-UI kan tilføje og redigere én printer ad gangen via den
eksisterende lokale serverfunktion. Tilmeldingen indsamler:

- model;
- synligt navn;
- privat IPv4-adresse på værkstedets LAN;
- serienummer;
- LAN-adgangskode;
- pladetype.

Ved en ny printer er aktivér-feltet som standard slået fra. Læreren kan vælge
at aktivere printeren efter kontrol af identitet, forbindelse, plade og kamera.
Ved redigering bevarer et tomt LAN-felt den eksisterende adgangskode. Hvis
serveren afviser en ændring, vises fejlen; den tidligere opsætning bevares.

Printerens aktive opsætning skal bevares ved en softwareopdatering. En
deltaopdatering må ikke erstatte printere, LAN-koder, certifikatfingeraftryk,
kamerareferencer eller lærerens aktiveringsvalg.

### Er det printeren eller køen, der er på pause?

- **Printeren er på pause** gælder det aktuelle print. Se på printerens
  skærm, hvad du skal gøre for at fortsætte.
- **Printkøen er sat på pause** betyder, at køen venter med at starte nye
  print. Et print, der allerede er i gang, kan fortsætte.

Begge beskeder kan stå der samtidig. Vent med at frigive pladen, til
printet er afsluttet, og du har kontrolleret, at pladen er tom.

## Stop og genstart på printeren

Hvis du afbryder et print på printerens skærm, kan du fortsætte fra
**Ryd printplade**, når køen har genkendt stoppet. Starter du det samme
print igen på skærmen, skifter siden til **Printeren arbejder**. Vent, til
printeren er færdig. En tidligere bekræftelse gælder ikke det nye print.

Fjern printet og alle rester. Vælg **Jeg har ryddet pladen** ved den
rigtige printer, når pladen er tom. Næste print i køen kan derefter starte.
Mister du forbindelsen, kan du vælge **Hent status igen**. Kontrollér
pladen igen, før du eventuelt gentager bekræftelsen.

Hvis printeren melder en fejl, eller køen ikke kan afgøre, hvilket print
der er stoppet, skal en lærer fortsat vælge **Kontrollér printeren**.

## Plade- og kamerastandard

Pladen skal altid kontrolleres og frigives manuelt. Kameravisningen
hjælper læreren med at vurdere pladen. Hverken et foto eller en
færdigmelding frigiver den automatisk.

### Gemte billeder fra A1 mini

For print fra værkstedets kø gemmer serveren ét billede lige inden
startkommandoen, ét når printeren bekræfter afslutningen, og ét efter
ca. 20 minutters sammenhængende tomgang. Det sidste billede tages kun
én gang og kan blive lidt forsinket, hvis kameraet kortvarigt er optaget.
En ny start, en fejl, et hul i printerens status
eller en servergenstart afbryder ventetiden. Et gammelt færdigsignal
alene opretter ingen fotoserie. P1S, H2D og demo er undtaget.

Åbn `school/cameras/<printer-id>/print-photos/` i serverens datamappe
for at kopiere eller redigere et billede. Filnavnet indeholder UTC-tid,
printets interne id og `foer-start`, `faerdig` eller `inaktiv-20-min`.
Før-billedet hører til det kommende print. En sendt startkommando kan
stadig mangle svar. Brug køen for at se, om printeren kom i gang.

Billederne gemmes i kameraets opløsning som WebP med kvalitet 85.
Komprimeringen er med tab. Gem en arbejdskopi ved redigering.
De gemte fotos er adskilt fra **Vis kamera** og ændrer aldrig pladens
status. Kamerasvar kan give ventetid før start. Køen kontrollerer plade,
printer og filament igen efter fotoet. Et manglende billede logges lokalt,
og printet kan fortsætte, når køens normale betingelser er opfyldt.
Se [opbevaring og backup](QUEUE-FILE-LIFECYCLE.md#printfotos).

Køen måler ikke pladens temperatur.

## LAN og beskyttelse

Brug kun printere på det forventede private LAN. En public pakke må ikke
indeholde skolens aktuelle printerkoder, certifikater, kamerabilleder,
referenceområder eller andre skoleprofiler. Testdata og træningsbilleder skal
holdes uden for kilde- og releaseeksporten.

Målhardwaretest og modeldækning skal stadig gennemføres. Denne side beskriver
den aktuelle generiske onboarding og dens pilotbegrænsninger.
