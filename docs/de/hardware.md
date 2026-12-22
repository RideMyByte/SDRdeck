# Hardware

[English](../hardware.md)

Die Edge nutzt [SoapySDR](https://github.com/pothosware/SoapySDR). Der Container enthält die quelloffenen Module für RTL-SDR, Airspy, HackRF, LimeSDR und SoapyRemote. `SDRDECK_SOURCE` nimmt die Geräteargumente von SoapySDR, zum Beispiel `soapy:driver=rtlsdr,serial=00000001`.

Ein Empfänger kann nur von einem Programm zur Zeit genutzt werden. Andere SDR-Software vorher beenden.

## SDRplay

Die SDRplay-API ist proprietär und nicht Teil dieses Projekts oder seiner Images. Installiere die API und das Modul SoapySDRPlay auf dem Rechner und starte die Edge dort ohne Docker, mit `SDRDECK_SOURCE=soapy:driver=sdrplay`.

Das analoge Filter dieser Empfänger hat feste Breiten. Zwischen 1,536 und 5 MS/s kann das breiteste Filter ohne Spiegelungen deutlich schmaler sein als die Abtastrate; die Oberfläche schattiert den Teil des Bereichs, den das Filter dämpft.

## Antennen, Bänder und Kanäle

Die Einstellungen des Empfängers bauen in drei Ebenen aufeinander auf. Sie gelten immer dann, wenn der Hub den Empfänger selbst umstimmt: für eine geplante Aufnahme, eine Suche oder eine Decoder-Runde. Wer zuhört und von Hand etwas ändert, behält seine Einstellungen.

1. **Antennen** (*Einstellungen → Empfänger → Antennen*): was an jedem Eingang hängt, wie es gebaut und montiert ist, und der Bereich, in dem es die erste Wahl ist. Der engste Bereich gewinnt.
2. **Bänder**: Verstärkung, Automatik, Sperrfilter und Abtastrate für einen Bereich. Eine Bandregel ändert nur, was sie nennt; sie kann auch eine andere Antenne wählen.
3. **Kanäle**: Regeln schmaler als 100 kHz, für einen Satelliten oder einen schwachen Dienst. Sie ergänzen das Band, in dem sie liegen, zum Beispiel mehr Verstärkung und keine Automatik für einen Wettersatelliten.

Der Empfänger hat einen Tuner, die Verstärkung gilt also immer für den ganzen Bereich. Eine Kanalregel wirkt deshalb nur, wenn der Empfänger allein für diesen Kanal umgestimmt wird.

## Uhrzeit ohne Internet

Ein Raspberry Pi hat keine Uhr mit Batterie. Ohne Internet startet er mit der Zeit, zu der er ausgeschaltet wurde, und Pläne, Satellitenüberflüge und FT8 gehen schief. SDRdeck kann die Zeit über [chrony](https://chrony-project.org/) aus zwei Quellen nehmen:

- **DCF77** (Deutschland und Nachbarn, 77,5 kHz, an einer Lang- oder Kurzwellenantenne): Der DCF77-Decoder gibt jede Minute, bei der er sicher ist, an chrony weiter. Auf Sendung lag er 0,1 s zu spät, mit einer Streuung von 0,03 s gegenüber der Internetzeit; das gleicht die Einstellung aus. Hat chrony fünf Minuten lang keine Quelle und hört niemand zu, stellt der Hub den Empfänger für vier Minuten auf 77,5 kHz, höchstens jede halbe Stunde. Administratoren können das auch im Auslastungsfenster oben starten.
- **GPS per USB** über gpsd. Übliche Empfänger mit u-blox-Chip werden beim Einstecken erkannt. Ohne PPS-Leitung kommt die Zeit um einen geräteabhängigen Betrag zu spät; den einmal messen (siehe Kommentar in der Einstellungsdatei).

```sh
sudo apt install chrony gpsd gpsd-clients
sudo install -m644 packaging/chrony/sdrdeck.conf /etc/chrony/conf.d/sdrdeck.conf
sudo install -D -m644 packaging/chrony/chrony.service.d-sdrdeck.conf /etc/systemd/system/chrony.service.d/sdrdeck.conf
sudo sed -i 's/^GPSD_OPTIONS=""/GPSD_OPTIONS="-n"/' /etc/default/gpsd
sudo systemctl daemon-reload && sudo systemctl restart chrony gpsd
chronyc sources
```

Die zweite Datei erlaubt dem Benutzer `sdrdeck`, in chronys DCF77-Socket zu schreiben. Internet-Server bleiben bevorzugt, solange sie erreichbar sind. Oben erscheint eine Warnung, solange die Uhr nicht gestellt ist, und das Auslastungsfenster zeigt, woher die Zeit kommt.

## Dateien

`file:PFAD?rate=2000000&center=98000000&format=cf32` spielt eine Aufnahme in einer Schleife ab. `cs16` geht ebenfalls.
