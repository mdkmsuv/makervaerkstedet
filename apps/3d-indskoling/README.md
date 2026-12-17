# 3D-værksted Indskoling

Et tegneværksted til 1. klasse. Barnet tegner en figur med mus eller finger og ser den vokse frem i 3D. Værkstedet bruger ét materiale. Pynten er et lavt relief i samme model.

[Åbn 3D-værksted Indskoling på Skoleværkstedet](https://skoleværkstedet.dk/makervaerkstedet/3d-indskoling/). I webudgaven følger henteknappen den valgte visning. Vælg **3D** eller **Se lag** og tryk **Færdig → Hent STL** for at hente den samlede figur. Vælg **Træ → Færdig → Hent SVG** for at hente skærelinjer og gravering. **Mine projekter** gemmer og åbner tegningen på enheden. Klassevalg, lærerstyring og aflevering i skolens printkø kræver den installerede udgave.

## Første opgave

Prøv at sige »Lav et dyr, ingen har set før. Hvad kan du tegne på det, så jeg kan kende det?«

1. Tryk **Vis mig** for at se et eksempel. **Min tur** lukker eksemplet. Har enheden en lokal dansk stemme, ledsager den de tre trin.
2. Vælg **Tegn selv** for at tegne frit, eller **Tegn efter** for at følge en stiplet kant. Du beholder det, du allerede har tegnet. Vælg **Nyt projekt**, hvis du vil starte forfra. Tegn hele vejen rundt. Man må gerne løfte fingeren og fortsætte med en ny streg.
3. Vælg **Fyld** og tryk i midten. Ved en lille åbning kan to prikker vise, hvor barnet kan tegne den sidste streg.
4. Vælg **Pynt**. **Se hvordan** viser en kort øvelse med øjne og mund. Tryk på de gule prikker og tegn langs stregerne, eller find selv på pynt. **Skjul hjælp** fjerner hjælpen. Under fri tegning kan barnet selv slå **Vis prikker** til, hvis der er plads til et ansigt. Drej figuren. Se den fra siden, og prøv **Lav** og **Høj**.
5. Tryk på **Færdig**. Ved flere dele kan **Vis hvor** pege på mulige forbindelser. Barnet tegner selv broerne.
6. I skoleappen vælger barnet **3D** eller **Se lag** for at sende figuren til print. Vælg **Træ** for at sende tegningen til laserkøen. Barnet kan gå tilbage og tegne videre, indtil afleveringen er bekræftet.

## Lærerens valg af Tegn efter

Vælg **Apps og internet → 3D-værksted Indskoling → Tegn efter** i lærerpanelet. Valget er slået til fra start og gælder alle elever på den samme server. Med **Fra** får eleven et tomt ark i **Tegn selv**. Skabeloner, eksempel og idéknapper forsvinder også i åbne projekter. Eleverne kan stadig se **Vis mig**, få hjælp til pynt og arbejde med lag. Valget ændrer ingen projektdata. Ved **Til** skal elever i et igangværende projekt selv vælge **Tegn efter** igen.

Funktionen kræver den tilhørende opdatering af både server og elevsystem. Elevens lokale appvært leverer valget ved start og via `/_elevhub/valg.json` under arbejdet. HTML-filen alene har ingen forbindelse til lærerpanelet.

## En øvelse med to lag

Lad barnet tegne en bund og en mund, og spørg »Hvad tror du, der sker, når du visker munden ud?«

- **1 · Bund** er selve figuren. **Tegn** og **Fyld** vælger bunden.
- **2 · Pynt** ligger oven på bunden. En lås viser, at bunden er beskyttet. **Visk ud** og **Hul** fjerner kun pynt, når dette lag er valgt. Viskelæderet bliver på laget, også når al pynt er væk. Vælg bunden for at ændre selve figuren.
- **Se lag** viser, hvad eleven har tegnet i hvert lag. Træk i skyderen mellem **Saml** og **Skil ad**. De stiplede streger viser, hvor pynten hører til. Vælg et lag i visningen for at tegne videre. **3D** viser det samlede resultat.

De to lag hjælper barnet med at forstå sin opbygning. Afstanden er kun synlig i lagvisningen. Den ændrer hverken projekt, mål eller printfil. Printeren bygger stadig figuren i mange tynde lag. Ingen hjælpeprikker eller stiplede linjer kommer med i filen.

## Aflevering i Makerværkstedet

**3D og Se lag** bruger **Færdig → Send til print**. Tryk på én farve og bekræft med **Ja, send til print**. Appen henter de aktuelle farver via `GET /api/print/colours`. Hvis farverne mangler, kan barnet stadig vælge **Vælg for mig**. Filnavnet bygger på projektets titel. Afleveringen sender den samlede figur som binær STL med én farve eller `any`, standardkvalitet og et fast afleverings-id via `POST /api/jobs`.

**Træ** bruger **Færdig → Send til laserkø**. Se tegningen, målene og navnet, og bekræft med **Ja, send til laserkø**. Yderkanter og huller skæres. Pynten graveres som streger. Klasse, elevnavn og projekttitel kommer fra det åbne projekt. Laserkøen modtager de første 60 tegn af titlen, tegningen som SVG i millimeter og et fast afleverings-id via `POST /api/laser/submit`. Læreren styrer det videre arbejde.

Fra appversion 0.5.0 er både `print-job-v1` og `laser-submit-v1` med i appens manifest. Feltet `aflevering` bevarer `print-job` som primær kø. Den lokale gateway åbner de to ruter ud fra appens rettigheder. Uden laserrettigheden kan eleven hente SVG i Træ. Appen kræver mindst core `2.1.0~20261118.1`.

**Gemt i udbakken** betyder, at filen venter på forbindelse eller farve. **Din figur er modtaget** og **Modtaget i laserkøen** viser køens kvitteringsnummer. Fysisk arbejde kræver stadig læreren. Hvis svaret mangler, genbruger appen id'et ved genforsøg af samme aflevering i det åbne projekt. Få en voksen til at tjekke køen, før en usikker aflevering gentages efter genåbning. Ved en afvist farve beder appen om et nyt valg. Ved elevskift rydder appen printvalg og begge kvitteringer.

De seks guider og demonstrationen er adskilt fra elevens data. En guide kan hverken fyldes, gemmes som elevens værk eller hentes til print. En ny guide bevarer tegningen. **Flere** giver adgang til at trække en cirkel, firkant eller trekant ud, flytte en del eller sætte et hul på 6 mm. Fortryd og Gentag virker også med Ctrl+Z og Ctrl+Y. På tegnearket flytter piletasterne sigtekornet, Skift giver større trin, og Enter bruger værktøjet.

## Voksne og filer

I skoleappen og den selvstændige HTML-fil viser **Færdig → Til en voksen** mål og lokale downloads. STL er en binær model i millimeter med en samlet højde på 2–25 mm. Pynten bruger 0,85 mm af højden. Den grønne farve er til skærmen. Den fysiske farve afhænger af materialet. I trævisningen bliver pynt til graveringslinjer. SVG-filens røde og blå streger angiver henholdsvis snit og gravering. Tjek mål, samlinger, tynde steder og huller i den relevante software før brug.

Appen har ingen direkte maskinstyring. Visningen er en skitse. Den kontrollerer hverken styrke, maskinindstillinger eller fysisk pasform. Pynten er begrænset til underlaget. Flyttes en del ud under pynt, kan pynten blive beskåret. Fortryd genskaber den.

## Udgaver

- Hjemmesiden bygges særskilt med `npm run build -- --website` til `dist/website/`. Webudgaven indeholder hverken farvevalg, printdialog eller kald til printkøen. Ved publicering lægges den tilhørende kildepakke med licenser som `kildekode.zip` ved siden af `index.html`. Linket **Værksteder** går til mappen ovenfor.

- Åbn `dist/3D-vaerksted-Indskoling.html` direkte i en moderne browser efter bygning. Alle ressourcer ligger i filen. **Mine projekter** gemmer og åbner `.3dindskoling.mkv` på enheden. Gem manuelt. Her viser printdialogen prøvefarver og henter en STL med farvenavnet i filnavnet. Den selvstændige fil har ingen forbindelse til printkøen. STL-filen indeholder kun geometrien.
- I Makerværkstedet bruger appen projektbroen og skolens tema. Autogem arbejder lokalt efter navngivning og pauser ved en historisk version. **Nyt projekt** går via det fælles elevskift. Projektfiler har schema 1, højst 5 MiB, 240 dele og 35.000 punkter. De indeholder kun geometri, reliefniveau, markering af udfyldte former og højde.

## Byg og afprøv

Kør i `apps/3d-indskoling` med Node.js og npm. Første installation skal have adgang til pakkerne. De genererede filer i `web/vendor/` og `dist/` holdes uden for Git.

```sh
npm ci
npm run build
```

Kør derefter i produktroden. SDK-prøven bruger midlertidige syntetiske projekter og en isoleret udbakke, som aldrig videresender noget. Genstart prøven efter ny bygning.

```sh
python -B sdk/check_app.py --app 3d-indskoling
python -B apps/3d-indskoling/tests/queues.py
python -B sdk/preview.py --app 3d-indskoling
```

Webprøverne bruger Playwright fra produktrodens udviklingsafhængigheder og Chromium. Angiv eventuelt stien til Chromium i miljøvariablen `CHROMIUM`. Kør i appmappen i en anden terminal. Brug kun `--preview` med den lokale SDK-prøve på port 8893.

```sh
node tests/browser.cjs
node tests/browser.cjs --preview
npm run build -- --website
node tests/website.cjs
```

Prøverne kontrollerer bl.a. fri tegning, pyntehjælp, lagvisning, eksport, genåbning, mobilvisning og elevskift. De sammenligner både projektdata og STL før og efter, at pynt er tegnet og visket helt ud. SDK-prøven simulerer afvist gemning, mistet svar, genforsøg, køkvitteringer, manglende farve og lærerens lukning. `queues.py` kører selv en isoleret SDK-prøve med Playwright, midlertidige databaser, lokal laserindbakke og printkø uden maskindrivere. Den afprøver både direkte aflevering og videresendelse fra begge udbakker. Se `docs/NY-APP-GUIDE.md` for separat apppakke, katalog og udgivelse.

## Kreditering

Udviklet af Mathias Kusk Damgaard. Kreditering: Klostermarksskolen.

Makerværkstedets egne dele følger GPL-3.0-or-later. Se produktets `LICENSE`, `LICENSE-SCOPE.md` og `CREDITS.md`. Bygningen medtager licenser for Manifold 3.5.4 og Nunito fra de låste npm-pakker i `web/vendor/licenses.txt` og i den selvstændige HTML-fil.
