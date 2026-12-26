<div align="center">

# 🎓 TeachRelay
### Learn. Teach. Inspire.

**An AI-powered learning and peer-teaching platform that helps students find their voice, practice teaching, and become confident educators.**

[![Live App](https://img.shields.io/badge/Live%20App-Launch%20TeachRelay-6246ea?style=for-the-badge)](https://teachrelaygdg.ai.studio)
[![Google AI Studio](https://img.shields.io/badge/Google%20AI%20Studio-View%20Project-4285F4?style=for-the-badge)](https://aistudio.google.com/apps/1fb4659b-8d58-4d10-b22a-5935884de712)
[![GitHub](https://img.shields.io/badge/GitHub-Source%20Code-181717?style=for-the-badge)](https://github.com/sezaids/TeachRelay)

**GDG Cloud DevFest 2026 Buildathon**

</div>

## 💡 The Problem

Many students understand their subjects but struggle to **communicate clearly, speak confidently, and explain concepts to others**. Traditional learning often tests what students know, but rarely provides a safe, supportive space to practice *teaching* what they know or receive personalized feedback.

## 🚀 The Solution

**TeachRelay bridges the gap between learning a concept and confidently teaching it.** Learners can practice with interactive Gemini-powered AI students, understand where their explanations need improvement, track progress over time, and ultimately teach real peers in collaborative classrooms.

**Learn → Teach AI students → Receive feedback → Improve → Teach real peers**

## ✨ Features

### 🤖 1. AI Practice Classroom

Practice teaching with **Zahid, Sara, and Ahmed**, three Gemini-powered AI students with distinct personalities and learning needs. They follow explanations, ask meaningful questions, and challenge misconceptions instead of simply agreeing.

- **Microphone and text modes:** teach by speaking or typing; speech-to-text provides live captions and editable transcriptions.
- **AI student conversations:** address an individual student or invite class participation, with lesson context carried forward.
- **Interactive whiteboard:** draw diagrams and explain concepts visually.
- **Python Lab:** execute real Python examples using Pyodide in the browser.
- **PDF slides and screen sharing:** support demonstrations and presentations.
- **Student audio playback:** hear responses when an appropriate browser voice is available.
- **Flexible practice:** choose subject, topic, beginner/intermediate/advanced difficulty, session duration, and student count.

![TeachRelay AI Practice — Whiteboard](docs/screenshots/ai-practice-whiteboard.png)

*AI Practice: a Gemini-powered student responds to an explanation on the whiteboard.*

![TeachRelay AI Practice — Python Lab](docs/screenshots/ai-practice-python-lab.png)

*AI Practice: teaching conditional statements with the executable Python Lab.*

### 👥 2. Real Peer Classroom

Teach or learn alongside **real participants** using a room code and teacher/student roles. The Real Classroom brings collaborative tools and peer communication into one learning space.

- **WebRTC peer audio and video** with camera and microphone controls.
- **Live screen sharing** for demonstrations.
- **Synchronized whiteboard and slides** for collaborative explanations.
- **Real-time chat**, hand raising, and presenter switching.
- **Classroom timer**, participant list, and connection status.
- **Gemini AI Instructor supervision** for coordinating turns, identifying misconceptions, and summarizing lessons.
- WebSocket room synchronization and signaling, with **optional Redis** for deployments with multiple backend instances.

![TeachRelay Real Peer Classroom](docs/screenshots/real-peer-classroom.png)

*Real Peer Classroom: two connected participants, WebRTC status, and live classroom chat.*

### 📊 3. Dashboard

A central overview of teaching activity, completed sessions, average teaching scores, concept accuracy, total teaching time, and performance trends.

### 📈 4. My Progress

Track teaching improvement across topics and measure growth in communication, conceptual accuracy, explanation clarity, and engagement. See progress toward topic-based peer teacher qualification.

### 📝 5. Teaching Reports

After each practice session, Gemini evaluates **communication, concept accuracy, explanation clarity, and student engagement**. Reports provide evidence-linked observations, mistakes and corrections, strengths, weaknesses, and actionable goals for the next teaching session.

### 🏅 6. Peer Teacher Qualification

Qualification is **topic-specific** and excludes demo sessions. The current application requires:

1. **10 qualifying teaching sessions** for a topic.
2. At least **70/100 overall** and **75/100 concept accuracy** in each qualifying session.
3. **3 out of 3 correct answers** on the final assessment for that topic.

This is an in-app progress milestone, not an accredited teaching credential.

## 🧠 How It Works

```text
Teacher speaks or types
          ↓
Speech transcription / text input
          ↓
Gemini-powered student interaction
          ↓
Whiteboard · Python Lab · Slides
          ↓
Evidence-based teaching evaluation
          ↓
Progress tracking and qualification
          ↓
Teach real learners in a peer classroom
```

## 🛠️ Technology Stack

| Component | Technology |
| --- | --- |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS |
| Backend | Node.js, Express, TypeScript |
| AI reasoning and evaluation | Google Gemini via `@google/genai` |
| Teacher audio transcription | Gemini audio transcription; optional Google Cloud Speech-to-Text V2; browser fallback |
| Student speech | Browser speech synthesis |
| Live classroom synchronization | WebSockets (`ws`) |
| Remote audio, video and screen sharing | WebRTC |
| Python execution | Pyodide (Python/WebAssembly in browser) |
| Charts | Recharts |
| Local progress storage | Browser localStorage |
| Multi-instance synchronization | Optional Redis |
| Hosting | Google AI Studio / Google Cloud |

## ⚡ Getting Started

### Requirements

- Node.js and npm
- A Gemini API key
- A modern browser (Chrome or Edge recommended for microphone features)

### 1. Clone and install

```bash
git clone https://github.com/sezaids/TeachRelay.git
cd TeachRelay
npm install
```

### 2. Configure environment variables

Copy `.env.example` to `.env` (manually on Windows, or with `cp .env.example .env` in a Unix-like terminal) and configure your server-side Gemini API key:

```env
GEMINI_API_KEY=your_gemini_api_key
```

Additional optional configuration is documented in [`.env.example`](.env.example), including Google Cloud Speech-to-Text V2 settings and `REDIS_URL`. Cloud Speech-to-Text V2 requires an enabled API, appropriate credentials, and billing. Redis is **not required** for a single-instance setup.

**Security:** Never commit your `.env` file or API keys. The Gemini API key belongs on the server, not in browser source code.

### 3. Start the development server

```bash
npm run dev
```

Visit **http://localhost:3000**.

### Other commands

```bash
npm run lint       # TypeScript checks
npm run build      # Production frontend and server bundles
npm start          # Start the production server
```

## 🎬 Try the Demo

**AI Practice:** Open **AI Practice**, choose *Conditional Statements*, enter a session, explain `if`/`elif`/`else` using the whiteboard or Python Lab, ask Zahid, Sara, or Ahmed a question, and select **End & Evaluate** to inspect your teaching report.

**Real Classroom:** Open the published app in two browsers or devices, join the **same room code** as teacher and student, then test chat, live drawing, audio/video, presenter handoff, and screen sharing. Remote media connectivity can depend on network restrictions and TURN availability.

## 🔒 Privacy & Limitations

- Microphone, camera, and screen-sharing features require the user's browser permission.
- Browser speech recognition and installed text-to-speech voices vary by device; transcription is not guaranteed to be perfect.
- Peer-to-peer WebRTC can fail on restrictive networks without suitable TURN infrastructure.
- Current progress records and settings are stored in browser local storage, so they may not follow a user across browsers/devices.
- AI-generated evaluations are intended for practice and feedback, not formal educational accreditation.

## 🔗 Links

- **Live App:** https://teachrelaygdg.ai.studio
- **Google AI Studio:** https://aistudio.google.com/apps/1fb4659b-8d58-4d10-b22a-5935884de712
- **Source Code:** https://github.com/sezaids/TeachRelay

---

<div align="center">

### Learn. Teach. Inspire.
*Build confidence by teaching. Build knowledge by sharing.*

</div>
