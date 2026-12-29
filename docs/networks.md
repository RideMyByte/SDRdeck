# Statistics of the LoRa networks

"Results → Networks" shows how MeshCore, Meshtastic, MeshCom and Reticulum are doing **as heard by this station**. Every transmission counts, copies by repeaters and damaged ones included.

| Number | Meaning |
|---|---|
| Channel use | Time in which anybody was on the air ÷ time listened; overlapping transmissions count once. The time on the air follows from length, spreading factor and bandwidth. Hours without reception are marked, not counted as quiet. |
| Share on air | The same for a single station: the part of the time in which it was heard transmitting, on average and in its busiest hour. The European limit of 10 % at 869.4–869.65 MHz applies per station and hour (or recognised techniques such as listening before transmitting), so it belongs to this number and not to the channel use. It is a lower bound: damaged and direct packets do not name the station that sent them. |
| Copies | The same packet again within 15 minutes, sent on by a repeater. |
| Damaged | The header was read, the checksum was wrong. |
| Why damaged | *Collided*: another packet of the same network was on the air for more than 20 ms of it. *Too weak*: alone, but less than 4 dB above the limit for its spreading factor (−10 dB at SF8, −17.5 dB at SF11). *Unclear*: the rest. Likely reasons, not proof: a weak packet that collided counts as collided. |
| Heard directly | The station that sent a packet *last*. Signal strength belongs to it, not to the writer. |
| Reliability | Hours in which a station was heard ÷ hours in which at least 20 minutes were listened to, since it was first heard. |
| Important stations | Share of the packets with a path that passed a station. |
| Ways on the map | The most frequent way from a station to this one, as received. At first those of up to 40 stations; pointing at a station or tapping it shows its three most frequent ways and from whom it takes packets. Dotted: stations without a known place lie between. |
| Live on the map | Every packet that arrives lights up its known stations and the way to here for 6 seconds, for signed-in listeners. |
| Links | Neighbours in the paths, counted once per packet. Meshtastic names them only in traceroutes and neighbour lists. |

What to keep in mind:

- A path only shows ways that end here. Other parts of the network stay unseen.
- MeshCore names stations in a path by one to three bytes. If several known repeaters fit, the page says so and does not guess. A single match by one byte only is marked with "?", counts for itself and is left off the map, because most repeaters around are usually not known here.
- Direct packets name the way ahead, not the way behind, so they count for the use of the channel only.
- Meshtastic names the last station by one byte, older firmware not at all.

**Kept:** single transmissions for 14 days, sums by the hour for two years, in `mesh.db` in the data directory. It is not part of the daily backup. Contents and recipients are not stored there. Only signed-in listeners see the page; the public entrance has nothing of it.

## Sharing

Administrators can pass MeshCore packets on to an analyzer such as [CoreScope](https://github.com/Kpa-clawbot/CoreScope) under "Decoders → Settings". It is off by default. Name, region and a key made for this station become public there. Packets for single persons, still encrypted, only go out if you switch that on as well. The signal strength in dBm is left out, because an SDR does not know it. The station counts as online only while MeshCore is really being received.

Without a user name the station signs in with its key, as [meshcoretomqtt](https://github.com/Cisien/meshcoretomqtt) does. Some operators let only known stations in: give them the key that "Test the login" shows, or enter the user and password they give you.
