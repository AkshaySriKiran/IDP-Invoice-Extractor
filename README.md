# OmniParse IDP – Invoice Extraction

Hybrid app:

- **UI** — JavaScript (`index.html` + `app.js` + `styles.css`) on port **8080**
- **API** — Python FastAPI extraction backend on port **8001**

Use this so the maintenance app can keep port **8000**.

---

## Requirements

- Python **3.10+**
- Modern browser (Chrome / Edge / Firefox)
- Optional:
  - **Gemini API key** (cloud extraction)
  - **Ollama** running locally (local extraction)

---

## 1) One-time setup (API)

```bash
cd /Users/akshayryali/2/backend
python3 -m venv .venv
source .venv/bin/activate
pip install -U pip
pip install -r requirements.txt
```

---

## 2) Run the project (two terminals)

### Terminal A — Python API

```bash
cd /Users/akshayryali/2
./start-api.sh
```

API: [http://127.0.0.1:8001](http://127.0.0.1:8001)  
Swagger docs: [http://127.0.0.1:8001/docs](http://127.0.0.1:8001/docs)

### Terminal B — UI

```bash
cd /Users/akshayryali/2
./start.sh
```

UI: [http://localhost:8080](http://localhost:8080)

---

## 3) Use the app

1. Open [http://localhost:8080](http://localhost:8080)
2. Confirm header status shows **Python API Ready**
3. Choose engine:
   - **Gemini API** → paste your key → **Verify Key**
   - **Ollama** → set endpoint/model → **Sync**
4. Prefer **OCR Vision** for scanned invoices
5. Upload a PDF / JPG / PNG / TXT invoice
6. Edit rows in the grid if needed → **Export to Excel**

---

## Ports (both apps at once)

| App | Port | URL |
|-----|------|-----|
| Maintenance app (`/1`) | 8000 | http://localhost:8000 |
| Invoice UI (`/2`) | 8080 | http://localhost:8080 |
| Invoice API (`/2/backend`) | 8001 | http://127.0.0.1:8001 |

---

## Optional: API defaults via env

```bash
cd /Users/akshayryali/2/backend
export GEMINI_API_KEY="your_key_here"
export GEMINI_MODEL="gemini-3.5-flash"
export OLLAMA_URL="http://localhost:11434"
export OLLAMA_MODEL="llava"
./start-api.sh
```

You can still pass the Gemini key from the UI; the UI forwards it to the API on each extract.

---

## Fallback behavior

If the Python API is **not** running, the UI still works with the **in-browser** extractor and shows:

`Python API not reachable … using in-browser extractor`

Start the API with `./start-api.sh` to use the FastAPI path.

---

## Useful checks

```bash
# API health
curl http://127.0.0.1:8001/api/health

# UI root
curl -I http://localhost:8080/
```

---

## Project layout

```text
/Users/akshayryali/2/
├── index.html          # UI
├── app.js              # UI logic (calls API when available)
├── styles.css
├── start.sh            # UI server :8080
├── start-api.sh        # FastAPI server :8001
└── backend/
    ├── app/
    │   ├── main.py
    │   ├── extractors/
    │   └── pdf_utils.py
    ├── requirements.txt
    └── start-api.sh
```
