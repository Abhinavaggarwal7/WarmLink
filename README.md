# WarmLink

**Share warmth. Match needs. Deliver hope.**

WarmLink is a responsive community coordination dashboard for winter essentials, built for a Lucknow, India demonstration. It connects individual donations with NGO needs and tracks each reserved handoff through delivery.

## Run locally

```bash
cd frontend
npm install
npm run dev
```

Vite prints the local development URL. To create and serve a production build:

```bash
npm run build
npm run preview
```

## Project structure

```text
WarmLink/
├── frontend/              # React + Vite application
│   ├── src/
│   │   ├── App.jsx         # Navigation, views, forms and reusable UI
│   │   ├── style.css       # Responsive visual system
│   │   └── services/
│   │       └── api.js      # All data access and rule-based matching
│   ├── index.html
│   └── vite.config.js
├── backend/                # Reserved for the later AWS integration phase
├── tests/                  # Reserved for future automated tests
├── .gitignore
└── README.md
```

## Phase 1 data

All records are fictional, clearly marked demo data for Lucknow. The frontend service seeds 10 donations, 8 NGO requests, and 2 completed deliveries in browser localStorage. New donations, requests, reservations, delivery updates, activity and dashboard totals are persisted locally. Use **Reset demo data** in the sidebar to restore the initial dataset.

Smart matches are explainable and rule based: only available donations and open requests qualify; categories must match and donations must cover the request quantity. High urgency and same locality rank first, followed by the smallest surplus; oldest request breaks a final tie. Each donation and request can be reserved once. Surplus quantity is shown separately and remains attached to the reserved donation in this MVP.

## AWS integration later

No AWS resources were created and no deployment was performed. `frontend/src/services/api.js` is the sole data boundary for the components. Replace its localStorage implementation with calls to the existing `WarmLinkBackend` Lambda through an API endpoint in the later phase. That integration will need endpoint configuration, request/response mapping, backend validation and error handling; this project contains no credentials and does not yet call AWS.
