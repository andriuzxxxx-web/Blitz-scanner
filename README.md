# Blitz Scanner

A mobile-first document scanner PWA. Photos are processed and stored locally in the browser; the app does not upload documents to a server.

## Run locally

```sh
npm install
npm run dev
```

For browser regression tests, run `npx playwright install chromium` once and then `npm test`.

Camera access requires HTTPS (or `localhost`) and a browser permission. On Android Chrome, use the rear camera and install the app from the browser menu. Imported images can be used without camera access.

## GitHub Pages

The GitHub Actions workflow builds the app with the `/Blitz-scanner/` base path and deploys it to GitHub Pages when `main` is updated. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions**. The resulting website is public, but documents stay in the user's browser.

## MVP features

- Rear-camera capture and multi-image import.
- Local document-edge detection, automatic perspective correction, manual corner adjustment and adaptive contrast/sharpening in document mode.
- Original-image retention, page preview, rotation, reordering, deletion, naming and grouping.
- IndexedDB project recovery after closing the tab.
- A4 PDF export in a worker, with quality/file-size presets and optional one-PDF-per-group export.
- PWA app shell caching for offline access after the first visit.

Image processing and PDF generation run in workers. OpenCV is loaded from the app's own origin on first use and cached for subsequent offline use. Automatic detection can fail on low-contrast or obscured edges; estimated boundaries are flagged for review. Use **Apkirpti** or **Taisyti apkirpimą** in the preview to adjust the four corners without losing the original. Curved book pages are not flattened. Browser camera, storage quota and available memory vary by device; camera access and sufficient browser storage are required for the complete workflow.

The footer shows the package version and, on GitHub Actions builds, the first eight characters of the deployment commit (local builds show `local`). Reload the app after deployment to check the installed build. Update the version in `package.json` and `package-lock.json` with `npm version <version> --no-git-tag-version` for releases.
