# Elevhub administration fra Windows

## Lokal adgang på elevcomputeren

På den konfigurerede Linux-elevcomputer åbner **Ctrl+Alt+A** det eksisterende
lokale admin-login, også mens et værksted har fokus. Log ind med den allerede
oprettede lokale administrators adgangskode. Genvejen opretter ingen konto
og ændrer ingen adgangskode; lærerens aktive pause spærrer genvejen.

Der er ingen Admin-knap på elevbjælken. **Ctrl+Alt+B** går til elevens
startside via samme gem-/afslutningsvalg som **Til start**. Vælger eleven
at fortsætte, eller svarer værkstedet ikke, forbliver arbejdet åbent.

I den lokale grafiske adminsession afslutter **Ctrl+Alt+B** adminsessionen
som **Log ud** og vender tilbage til elevskærmen med samme anmodning om
startsiden. Et åbent elevværksted får først det normale gem-/afslutningsvalg.
En fejl i anmodningen spærrer ikke administratorens retur til elevskærmen.
På den almindelige konsols loginprompt, før login, bruges konsollens
eksisterende **Ctrl+Alt+F1** til at vende tilbage til elevskærmen.
Den faktiske login- og skærmskiftefunktion skal prøves på en Linux-testmaskine;
en WSL/Xvfb-test efterviser kun genvejshåndteringen.

## Administration fra Windows

Dobbeltklik på `Open-Elevhub-Administration.cmd`. Computerlisten er som
standard `ansible/inventory/skole/fra-serveren.py`, der henter de tændte
elevcomputere fra serveren. Vælg eventuelt en vært, og opdatér **Hele elevsystemet**.
**Tjek ændringer** bruger `koer.sh tjek`; **Anvend opdatering** bruger
`koer.sh koer`. Output åbnes i et separat PowerShell-vindue, så brugeren ikke
skal skrive kommandoer.

Launcheren bruger den eksisterende `ansible/koer.sh`, som sætter
`ANSIBLE_CONFIG` eksplicit. Den ændrer ikke SSH-værtsnøgler, credentials eller
private nøgler og slår ikke host-key checking fra. Windows-stier konverteres
med `wslpath`, og argumenterne sendes som separate argumenter.

`Hele elevsystemet` viser en ekstra advarsel, fordi baggrundstjenester kan blive
genstartet. En elevskærm, der er i brug, genstartes ikke; ændringen virker fra
næste opstart (`-e kiosk_genstart_nu=true` tvinger genstart). Vinduet starter
ikke en opdatering, før brugeren vælger en handling. Elevprojekter slettes ikke af opdateringsværktøjet.

Elevcomputerne behøver ikke faste IP-adresser. Hver computer melder sig til
serveren med sin egen enhedsnøgle og sender sin adresse og offentlige
SSH-værtsnøgle med. `fra-serveren.py` henter listen over den fastlåste
SSH-forbindelse til serveren. SSH til elevcomputerne godkendes under computerens
navn, ikke dens IP-adresse, og kun med den nøgle, serveren har modtaget fra netop
den computer. En computer, der er slukket (ikke set i 15 minutter), springes
over. Hvis serveren endnu ikke har modtaget nøglen, afvises computeren med en
besked. Ansible viser den som `[ERROR]: Elevhub: …`, men de øvrige computere
fortsætter. Oversigt uden Ansible:

```bash
python3 ansible/inventory/skole/fra-serveren.py --vis
```

Den statiske `hosts.yml` kan stadig vælges, fx til en enkelt maskine uden
serverforbindelse.

Kør parser/argumenttest uden WSL-kørsel:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Elevhub-Administration.ps1 -Test
```
