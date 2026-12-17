# Tegn og print

Et selvstændigt elevværksted, hvor eleven tegner en figur, ser den som
3D-model og kan aflevere den til skolens printkø. På elevcomputeren følger
værkstedet lærerpanelets valg og bruger skolens farver og logo.

Under **Apps og internet → Tegn og print** kan læreren vælge **Lukket**,
**Fyld akvariet** eller **Fri tegning**. Akvariet viser en kort billedvej fra
lineal til fisk. Eleven måler en prøvefisk og tegner sin egen. Minus og plus
ændrer fiskens længste mål med 1 cm fra 2 til 5 cm. Modellen er 1,4 mm tyk og
får automatisk et gennemgående ophængshul på 2,8 mm. En smal fisk får et lille
integreret øje. Hvert job indeholder én fisk.

Fri tegning giver adgang til frihånd, punkter og SVG. Her kan modellen også
hentes som STL i millimeter. Fri tegning og akvariefisken huskes hver for sig
i den åbne fane ved skift af aktivitet.

Tegn og print 1.0.1 kræver elevsystem `2.1.0~20261217.1` eller nyere og en
skoleserver med aktivitetsvalget for Tegn og print. Elevcomputeren skal have
forbindelse til skoleserveren.
Elevstart skjuler værkstedet ved serverudfald. Når serveren svarer igen,
viser elevstart lærerens aktuelle valg på de computere, der har appen
installeret. Værkstedet bruger skolens lokale netværk.

## Byg og prøv lokalt

Kør fra produktroden. `npm ci` installerer de fastlåste byggeafhængigheder
fra den fælles `package-lock.json` og er nødvendig, når de mangler lokalt.

```powershell
npm ci
node apps/tegnprint/build.mjs
python -B sdk/check_app.py --app tegnprint
node --test tests/tegnprint-browser.test.mjs
```

Browserprøven bruger Playwright, en lokal testserver og simulerede
kvitteringer. Den kan køres fra appgrenen uden kontakt til skolens printkø.
Prøv den rigtige gateway med `python -B sdk/preview.py --app tegnprint` i
en systemkilde med den krævede elevversion og de byggede appfiler. Åbn
`http://127.0.0.1:8893/`, tegn en figur, se den i 3D, og vælg **Send til print**.
Den midlertidige udbakke gemmer modellen lokalt. Ctrl+C lukker prøven.

Afprøv STL-download fra en almindelig lokal webserver i et separat vindue.
Åbn `http://127.0.0.1:8894/?standalone=1` og vælg **Hent STL**.

```powershell
python -B -m http.server 8894 --bind 127.0.0.1 --directory apps/tegnprint/web
```

```powershell
node --test tests/tegnprint-geometry.test.mjs tests/tegnprint-print.test.mjs tests/tegnprint-suspension.test.mjs
```

## Kø og apppakke

Appen får adgang til køen gennem `print-job-v1`. Den lokale gateway tager
imod `POST /api/jobs` med binær STL, kodet `X-Filename`, et fast
`X-Request-ID` og aktivitetens `X-Tegnprint-Mode`. Den kontrollerer, at
aktiviteten stadig er åben, validerer oprindelse, fil og størrelse og
videresender gennem skolens printindgang i standardkvalitet og valgfri farve.
Status 202 betyder, at afleveringen venter i den lokale udbakke. En
kvittering med kø-id betyder, at modellen er modtaget. Skolens lærer kan
lukke printindgangen, som også bruges af 3D-værkstedet. Brug samme
afleveringsnummer og fil, hvis præcis samme aflevering prøves igen.

På Debian 13, efter browserbygget, kan appen pakkes for sig med
Makerværkstedets almindelige pakkeværktøj. `out/tegnprint` er en lokal
arbejdsmappe til inputlås, pakke og byggekvittering.

```bash
python3 -B system/linux-elevhub/packaging/prepare_app_inputs.py \
  --source-root "$PWD" --app tegnprint --output-dir out/tegnprint
python3 -B system/linux-elevhub/packaging/build_debian.py \
  --input-lock out/tegnprint/makervaerkstedet-app-tegnprint.json \
  --output out/tegnprint/makervaerkstedet-app-tegnprint_1.0.1_all.deb
```

App-pakken ejer kun `usr/share/makervaerkstedet/apps/tegnprint/`.
Den modulære Debian-elevstart finder det installerede appmanifest.
Filerne og de medfølgende tredjepartslicenser fremgår af `files.json`.
Brug hele objektet fra `app.json` som descriptor i kataloginputtet sammen
med den byggede `.deb`-fils størrelse og SHA256. Medtag de eksisterende
appvalg i både katalog og apt-input, når Tegn og print føjes til et udvalg.
Det godkendte katalog gør appen tilgængelig under **Appkatalog** i
lærerpanelet, hvor læreren vælger de elevcomputere, der skal have appen.
En udgivelse kræver signeret appkatalog og prøveinstallation på en aftalt
elevenhed. Se [ny-app-guiden](../../docs/NY-APP-GUIDE.md) for katalog og
installation.
