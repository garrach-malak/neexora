# NEXORA — Learn Together. Grow Together.

NEXORA is an educational web platform combining cybersecurity awareness, student productivity, structured study tools, and real-time multiplayer challenges.

## Option 1: Open Directly in Your Browser (Zero Setup)

1. Extract the `.zip` folder anywhere on your computer.
2. Double-click **`NEXORA-OPEN-IN-BROWSER.html`** (or `index.html`) to open NEXORA directly in Chrome, Edge, Firefox, or Safari.
3. All modules (Dashboard, CyberShield, StudentHub, AI Corner, and Challenge Arena Solo + Multi-Tab Live Rooms) run directly in your browser with local persistence.

## Option 2: Full-Stack Multi-Device Server (Node.js 22+)

To host live multiplayer rooms across separate computers/phones with SQLite persistence:

1. Extract the `.zip` folder and open a terminal inside the `nexora` directory.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the server:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000` in your browser.
