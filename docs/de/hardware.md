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

## Dateien

`file:PFAD?rate=2000000&center=98000000&format=cf32` spielt eine Aufnahme in einer Schleife ab. `cs16` geht ebenfalls.
