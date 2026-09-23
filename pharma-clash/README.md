# Pharma Clash v2

A real-time 2–8 player pharmaceutical quiz battle built with Node.js, Express and WebSocket.

## Included
- 500-question Pharma MCQ bank in `data/pharma_mcq_bank_500.json`
- Original editable CSV in `data/pharma_mcq_bank_500.csv`
- 15-second questions
- 10/20/30 question voting with host tie-break
- Server-authoritative question selection and answer validation
- Randomized option order every match
- Difficulty progression
- Speed scoring and combo system
- 3-combo 10 HP attack
- Double Dose, Antidote and Adrenaline power-ups
- Reconnect session for temporary disconnects
- Mobile-first navy/blue/cyan/violet UI; no black/red-heavy theme
- Non-blocking feedback; no browser alert/confirm popups

## Run locally
1. Install Node.js 18+.
2. Run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:3000`.
5. To test multiplayer, open the URL from two devices on the same network using the host machine's LAN IP, e.g. `http://192.168.x.x:3000`.

## Deployment
This version uses a persistent WebSocket server. Deploy the Node app to a WebSocket-capable host such as Render, Railway, Fly.io or a VPS. A standard Vercel serverless function is not suitable for the persistent WebSocket server itself.

If you want a Vercel frontend later, split the frontend and WebSocket backend into separate deployments and set the production WebSocket URL in the client.
