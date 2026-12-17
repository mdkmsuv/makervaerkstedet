# Makerværkstedet

Makerværkstedet er lærerens kontrolsystem til skolens makerspace: maskiner,
Linux-elevcomputere, værksteder, workflows og fælles køer. Windows bruges til
hovedsystemet og lærerens browseradgang; elevværkstederne understøttes på
Linux. Systemet kan køre på én Windows-computer eller med en central
Windows-server/VM og en separat Windows-lasercomputer.

Kilden er opdelt i `system/` (hovedsystem), `apps/<id>/` (selvstændige
apps) og `sdk/` (skabelon og lokal prøve). Se
[appplatformen](docs/APP-PLATFORM.md) og
[sådan laver du en ny app](docs/NY-APP-GUIDE.md).
En app har egen version og pakke; skolens godkendte appkatalog styrer
installation, opdatering og fjernelse på de valgte elevcomputere.
**Apps og internet** styrer undervisningsadgang og er adskilt fra, om
softwaren er installeret. Skolens standardsæt gælder nye tilmeldte enheder.

Læreren kan forhåndsvise og gemme navn, PNG-logo, temafarve og skrifttype
under **Skoleprofil**. Profilen distribueres til tilmeldte enheder og
gemmes lokalt til offline brug. Både Laser og Folie har direkte adgang til
hjemmesidens SVG-bibliotek med lokal cache.

Har du en færdig Setup.exe og elev-ISO, så følg
[installation fra EXE og ISO](docs/INSTALLATION-FRA-EXE-OG-ISO.md) samt
leverancens README. Guiden skelner den eksisterende samlede `.2`-leverance fra den nye
modulære basis. Den leverede versions kvittering afgør, hvad der faktisk
er bygget, installeret og bootet.

Start ellers med [Kom godt i gang](docs/KOM-GODT-IGANG.md). Vælg dér mellem ren
installation og opdatering af Linux-elevcomputer eller Windows-server.
Installationsforløbet forklarer felter, forudsætninger, databevaring,
genoptagelse og næste skridt ved fejl. En ren installation opretter et nyt
system; en opdatering skal bevare aftalte projekter, identitet, tilmelding,
nøgler, konfiguration, køer og historik. Backup, gendannelse og genoptagelse
er særskilte handlinger.

Vigtige indgange:

- [To opsætninger](docs/TO-OPSAETNINGER.md)
- [3D-værksted Indskoling](apps/3d-indskoling/README.md) · [Prøv i browseren](https://skoleværkstedet.dk/makervaerkstedet/3d-indskoling/)
- [Lærerens kontrolpanel](docs/SERVERKONTROLPANEL.md)
- [Vedvarende opdateringskø](docs/OPDATERINGSKOE.md)
- [Backup og gendannelse](docs/MAKERSPACE-BACKUP.md)
- [Skolekonfiguration](docs/SKOLETILPASNING.md)
- [Arkitektur](docs/MAKERSPACE-ARKITEKTUR.md)
- [Printerfrigivelse](docs/PRINTERFRIGIVELSE.md)
- [Licenser og kreditering](CREDITS.md), [licensafgrænsning](LICENSE-SCOPE.md)

Læreren styrer den daglige drift gennem kontrolpanelet. Browseren sender ikke
private SSH-nøgler, scripts eller vilkårlige serverstier. Nye maskiner og
workflows registreres i administrationen; en registreret maskine er ikke
dermed automatisk understøttet hardware. En laserhandling giver lærerens
tilladelse til næste trin, men starter ikke fysisk udstyr uden den særskilte
stationsintegration.

Når serveren ikke kan nås, skal de lokale værksteder og Internet være åbne,
også efter kold opstart; eksterne tjenester kræver stadig netværk. Når forbindelsen vender tilbage, bruges lærerens
aktuelle valg igen.

Den offentlige kildeudgave bruger generiske Bauhaus-inspirerede skins.
Skolelogo, Klosterbrandstyle og andre lokale skoleprofiler hører til den
lokale opsætning. [Public release](docs/PUBLIC-RELEASE.md) beskriver eksport,
privat konfiguration og tredjepartsnotices. En almindelig commit er ikke en
installationsbestilling. En lokal kilde- eller byggeprøve er ikke dokumentation for en
publiceret installationsrelease fra GitHub.

GitHub skal være hele grundlaget for installation og opdatering, så den
oprindelige udviklingsmappe kan undværes. Programmet kører lokalt på skolens
computere. Skolens skin, opsætning, nøgler, projekter og køer bliver i den
lokale installation og dens backup. Se
[drift uden udviklingsmappen](docs/GITHUB-OPDATERINGER.md#drift-uden-udviklingsmappen)
for krav til byggeinputs og afprøvning; kildekoden alene er ikke en færdig
installationsudgivelse.

Denne udgave indeholder ingen AI til pladekontrol, laseranalyse eller anden
maskinstyring. Læreren vurderer kamerabilleder og frigiver plader manuelt.
CaDoodle, Datatræner, Kredsløb og SkoleGPT er udtaget af 2.0. Projektets egne nye
dele følger GPL-3.0-or-later; se [LICENSE](LICENSE) og
[licensafgrænsningen](LICENSE-SCOPE.md). Produktet er udviklet af Mathias
Kusk Damgaard med kreditering til Klostermarksskolen. Medfølgende
tredjepartskomponenter beholder deres egne licenser.
