# Quiz Poker

Ein Echtzeit-Schaetzquiz im Poker-Gewand: Der **Gamemaster** stellt eine
Schaetzfrage und kennt als Einziger die richtige Zahl, die **Spieler** bieten
mit ihrem Geld auf ihre Schaetzung. Alle sehen jederzeit, wie viel Geld die
anderen haben - und alle koennen ihre Webcam einschalten.

## Wie das Spiel laeuft

| Phase | Was passiert | Dauer |
|---|---|---|
| 1. Bietrunde | Die Frage steht sichtbar, die richtige Zahl bleibt geheim. Jeder setzt per Regler seinen Einsatz (bis zu seinem Kontostand). Alle Einsaetze sind oeffentlich. | 15 s |
| 2. Schaetzen | Jeder gibt genau eine Zahl ein. **Nur der Gamemaster sieht alle Schaetzungen und wie weit sie daneben liegen.** | einstellbar (15-60 s) |
| 3. Aufloesung | Die richtige Zahl wird aufgedeckt, die Spieler werden nach Naehe sortiert, der "Mund" jedes Spielers zeigt das Ergebnis. | automatisch |
| 4. Ergebnis | Tabelle mit Rang, Schaetzung, Abweichung, Hand, Einsatz, Gewinn und neuem Kontostand - plus Pot und reichstem Spieler. | bis der GM weiterklickt |

### Die Hand der Spieler

Die Hand kommt aus der **Naehe zur richtigen Zahl** - wer am naechsten dran
liegt, hat die beste Hand:

* Der Abstand wird ins Verhaeltnis zur Streuung aller Schaetzungen gesetzt,
  damit die Handstufe unabhaengig von der Groessenordnung der Frage ist.
* Aus diesem Wert ergibt sich die Handstufe: High Card, Pair, Two Pair,
  Three of a Kind, Straight, Flush, Full House, Four of a Kind, Straight Flush.
* **Straight oder besser** (also die oberen fuenf Stufen) gilt als gewonnen.
  Der Naeheste gewinnt immer, auch wenn alle weit daneben liegen.
* Wer nicht schaetzt, behaelt eine High Card und verliert seinen Einsatz.

### Auszahlung

```
Gute Hand (Straight+): Gewinn = Einsatz (zurueck) + Praemie x Handstufen-Multiplikator
Schwache Hand:         Gewinn = 0, der Einsatz geht in den Pot
Geld = Geld - Einsatz + Gewinn
```

Die Praemie (Standard 100) und die Startsumme (Standard 1000) stehen oben in
`server.js` unter `CONFIG`.

## Kameras

* "Kamera starten" fragt nur die **Kamera** ab (kein Mikrofon) und teilt das
  Bild ueber **WebRTC** direkt zwischen den Browsern (Peer-to-Peer).
* Jeder Spieler sieht alle Kameras im Raster unten; die eigene Kachel ist
  mit "(du)" markiert.
* Die Kamera laesst sich jederzeit wieder beenden.
* Die Video-Kacheln sind mit dem Namen und dem **aktuellen Geldstand**
  des Spielers beschriftet.
* Die Kamera funktioniert nur mit **HTTPS** oder auf `localhost`.
  Im Heimnetz reicht es, den Rechner per `http://localhost:3000` zu oeffnen;
  fuer andere Geraete im Netz braucht es HTTPS (siehe unten).
* Der Browser fragt dadurch auch nur nach der Kamera-Erlaubnis, nicht nach
  dem Mikrofon.

## Installation

Voraussetzung: Node.js 18 oder neuer.

```bash
cd quiz-poker
npm install
npm start
```

Der Server laeuft dann auf <http://localhost:3000>.

## Spielen

1. Erste Person oeffnet <http://localhost:3000>, gibt den Namen ein und klickt
   **Raum erstellen**. Sie ist automatisch der **Gamemaster**.
2. Der vierstellige Raumcode steht oben links (Klick kopiert ihn).
3. Alle anderen oeffnen dieselbe Adresse, geben Namen + Raumcode ein und
   klicken **Raum betreten**.
4. Kamera starten - fertig.

Der Gamemaster fuellt im Feld *Gamemaster* Kategorie, Frage, die **richtige
Zahl** (bleibt geheim), die Einheit und die Schrittweite der Eingabe aus und
klickt **Runde starten**. Mit **Beispiel-Frage laden** holt er sich eine fertige
Schaetzfrage.

Weitere Knoepfe des Gamemasters:

* **Bietrunde schliessen** - Phase 1 sofort beenden (offene Einsaetze werden 0).
* **Jetzt auswerten** - Phase 2 vorzeitig beenden.
* **Naechste Runde** - zurueck in die Lobby fuer die naechste Frage.

## Als eigene Webseite ins Internet stellen

**Wichtig:** Die Seite besteht aus zwei Teilen. Der Ordner `public/` ist nur die
Oberflaeche - das eigentliche Spiel (Raeume, Antworten, Geld) laeuft in
`server.js`. Ein Hoster, der nur statische Dateien ausliefert, kann das Quiz
deshalb **nicht** betreiben. Es braucht einen Hoster, der einen **Node-Prozess
dauerhaft laufen laesst**.

Die noetigen Konfigurationsdateien liegen bei: `render.yaml` und `Dockerfile`.
Damit laeuft dasselbe Projekt bei fast jedem Anbieter.

### Empfehlung: Render (kostenlos, ohne Kreditkarte)

1. Code zu GitHub hochladen (siehe unten).
2. Auf [render.com](https://render.com) anmelden und `New +` -> `Blueprint`
   waehlen, das Repository verbinden. Render liest `render.yaml` und legt den
   Web-Service automatisch an.
3. Nach ein bis zwei Minuten laeuft die Seite unter
   `https://quiz-poker-xxxx.onrender.com` - **mit HTTPS**, also funktioniert
   auch die Kamera.

Was du wissen musst: Der kostenlose Tarif schlaeft nach **15 Minuten ohne
Zugriff** ein. Beim ersten Aufruf danach braucht der Server etwa eine Minute,
bis die Seite laedt - die Spieler verbinden sich dann neu. Fuer dauerhaften
Betrieb gibt es dort einen Tarif ab etwa 7 $/Monat.

### Alternativen

| Anbieter | Gratis-Tarif | Laeuft durch? | Kreditkarte noetig |
|---|---|---|---|
| Render | 750 Stunden/Monat | nein, schlaeft nach 15 Min | nein |
| Railway | 5 $ Guthaben/Monat | bis das Guthaben aufgebraucht ist | nein |
| Fly.io | 5 $ Guthaben/Monat | ja, solange das Guthaben reicht | ja |
| Koyeb | 1 Service | nein, schlaeft nach 1 Std | ja |

Bei Railway und Fly.io reicht es, das Repository zu verbinden - beide erkennen
Node.js selbst. Der `Dockerfile` wird genutzt, wenn kein Startbefehl erkannt
wird.

### Code zu GitHub hochladen

```bash
cd quiz-poker
git init
git add .
git commit -m "Quiz Poker"
git branch -M main
git remote add origin https://github.com/DEIN-NAME/quiz-poker.git
git push -u origin main
```

Das Repository vorher auf GitHub anlegen. Die `.gitignore` sorgt dafuer, dass
`node_modules` nicht mit hochgeladen wird.

### Eigene Domain

Nach dem Deploy bei Render unter `Settings` -> `Custom Domain` die eigene
Domain eintragen und beim Domain-Anbieter den angezeigten CNAME-Eintrag
setzen. Das HTTPS-Zertifikat kommt automatisch.

### Eigener Server (VPS) mit Docker

```bash
docker build -t quiz-poker .
docker run -d -p 80:3000 --restart unless-stopped --name quiz-poker quiz-poker
```

Davor noch einen Reverse-Proxy mit Zertifikat setzen (z. B. Caddy), damit die
Kamera funktioniert - Browser erlauben sie nur ueber HTTPS.

### Warum nicht Vercel oder Netlify?

Beide sind fuer einzelne Funktionsaufrufe gebaut, nicht fuer dauerhafte
Verbindungen. Vercel beendet eine WebSocket-Verbindung nach spaetestens 300
Sekunden auf dem Gratis-Tarif, Netlify unterstuetzt WebSockets nur in einem
Vorab-Feature. Ein Quiz, das eine halbe Stunde laeuft, wuerde dort staendig die
Verbindung verlieren.

### Kameras ueber verschiedene Netze

WebRTC verbindet die Browser direkt; im gleichen Netz oder mit oeffentlicher
Adresse klappt das ohne weitere Einrichtung. Falls einzelne Spieler hinter
strengen Firmennetzen sitzen, kann ein TURN-Server noetig sein - die Adresse
traegt man in `public/app.js` bei `iceServers` ein.

## Projektstruktur

```
quiz-poker/
├── package.json
├── server.js            Spiellogik + Socket.IO + statische Dateien
├── render.yaml          Deploy-Vorlage fuer Render
├── Dockerfile           Bauplan fuer eigene Server / andere Hoster
├── .gitignore
├── .dockerignore
└── public/
    ├── index.html       Aufbau der Oberflaeche
    ├── style.css        Design (dunkler Pokertisch)
    └── app.js           Client: Zustand, Bieten, WebRTC, Mund-Animation
```

## Anpassen

* **Geld & Praemien:** `CONFIG` in `server.js`.
* **Maximale Spielerzahl:** `CONFIG.maxPlayers`.
* **Dauer der Bietrunde:** `setTimeout(..., 15000)` in `startRound()`.
* **Farben:** CSS-Variablen oben in `public/style.css`.
