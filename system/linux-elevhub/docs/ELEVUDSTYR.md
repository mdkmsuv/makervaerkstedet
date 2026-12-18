# Standby, skærm, lyd og USB

## I undervisningen

**Luk låget for at gå på standby.** Det gælder også med strømforsyning,
dock og ekstern skærm. Lad låget stå åbent under en præsentation.
Elevens programmer bliver åbne. Gem arbejdet, inden maskinen lægges væk.
Sørg for, at den faktisk er gået på standby.

**Sæt skærmkablet i.** Kiosken forsøger at vise det samme billede på begge
skærme. Hvis projektoren kræver en anden opløsning, kan billedet ændre
størrelse, indtil kablet tages ud. Et fast valg af både skærmstik og
opløsning i skolens opsætning går foran automatisk spejling.

**Tilslut mus, tastatur eller headset.** På en almindelig ny installation
styrer lydtasterne den valgte lydudgang. Mikrofontasten slår mikrofonens lyd
til og fra. En besked i bjælken viser resultatet. Værkstedet skal stadig have
lov til at bruge mikrofon eller kamera. En USB-nøgle fjernes med **Tag USB ud**.

## Prøv én computer først

1. Opdatér både elevens opdateringsprogram og elevkernen. Gem åbent arbejde
   og genstart. Prøv uden netværk, når installationen er færdig.
2. Skriv en prøvetekst. Luk låget på batteri og igen med strøm. Kontrollér
   standby og genoptagelse med samme åbne tekst. Gentag med en skærm tilsluttet.
   [Debian venter normalt 30 sekunder](https://manpages.debian.org/trixie/systemd/logind.conf.5.en.html)
   efter start og opvågning, mens udstyr registreres. En igangværende
   pakkeændring kan holde maskinen vågen.
3. Prøv HDMI før og efter start. Kontrollér begge skærme, tag kablet ud og
   tilslut det igen. Prøv også lærerens skærmpause og frigivelse.
4. Prøv peger, klik og rul med USB-mus samt indtastning med USB-tastatur.
   Afspil en testlyd. Prøv mikrofon med en testtone i det valgte værksted
   efter tilladelse. Gentag med et USB-headset og efter frakobling.
   Kontrollér eventuel HDMI-lyd særskilt.

## Ved fejl

På elevcomputeren kan teknikeren køre
`python3 /usr/local/lib/elevhub/hardware_status.py`. Værktøjet læser lokal
status uden at åbne kamera, mikrofon eller elevprojekter. Det sender intet.
X11 og standardlyden måles i den lokale grafiske brugersession. En separat
SSH-session kan vise `null` for disse felter.

| Felt | Det kan du kontrollere |
|---|---|
| `power` | Lågkontakt, standbytilstand og de aktive valg ved lukket låg. |
| `drm` og `x11` | Grafikdriver, registreret stik og aktiv opløsning. Ved manglende signal prøves også skærmens indgang og et kendt godt kabel. |
| `audio` | `available` betyder valgt lydkanal. `muted` betyder lydløs, `zero` betyder 0 %, `unavailable` betyder ingen brugbar kanal, og `null` betyder ukendt. |
| `input` og `usb_interfaces` | Registrerede typer. Ét headset kan have flere USB-funktioner. |

### Ældre installationer og nye modeller

En almindelig elevopdatering kan hente manglende lydpakker fra maskinens
godkendte Debian-kilder. En eksisterende PulseAudio-installation bevares.
De nye lydtaster bruger WirePlumber. Ved en ny installation henter Debian
også [firmware til grafik og lyd](../installation/debian/hardware-packages.json).
Grundlaget er Debians standarddrivere til bl.a. HDMI, USB-lyd, USB-mus,
tastaturer og UVC-webkameraer. Udstyr med særlige producentdrivere kræver
sin egen prøve. Bluetooth følger skolens tilvalg.

På en eksisterende [ThinkPad X390](https://psref.lenovo.com/syspool/Sys/PDF/ThinkPad/ThinkPad_X390/ThinkPad_X390_Spec.PDF)
kan en administrator kontrollere de relevante Intel-pakker med
`apt-cache policy firmware-intel-graphics firmware-intel-sound firmware-sof-signed`.
Hvis de mangler, og skolen har aktiveret Debians `non-free-firmware`, kan de
installeres under planlagt vedligehold. Gennemgå APTs forslag før godkendelse.

```sh
sudo apt-get update
sudo apt-get --no-remove --no-install-recommends install firmware-intel-graphics firmware-intel-sound firmware-sof-signed
```

Genstart og gentag prøven. Elevopdateringen ændrer ikke skolens valgte
pakkekilder. Se Debians oplysninger om
[Intel-grafik](https://packages.debian.org/trixie/firmware-intel-graphics)
og [lydfirmware](https://packages.debian.org/trixie/firmware-sof-signed).
