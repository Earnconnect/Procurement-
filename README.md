# NSDC Procurement Activity Board on Netlify

This folder is the complete website. Visitors sign in with an access code. Their role depends on which code they use:

| Code (environment variable) | Who gets it | What they can do |
| --- | --- | --- |
| `VIEWER_CODE` | Executive management | See everything; change nothing |
| `OFFICER_CODE` | Procurement desk officers | Add projects, post updates, record phases and payments |
| `ADMIN_CODE` | Head of Procurement and the board administrator | All of the above, plus set Stage owners and delete projects |

Project data is saved in Netlify Blobs, Netlify's built-in storage, through the function in `netlify/functions/api.mjs`. No outside database is needed. Open boards check for changes every 15 seconds, and straight away when someone saves.

## What is in the folder

```
public/index.html          the board itself
public/board-client.js     sign-in screen and the link to the data function
netlify/functions/api.mjs  the data function (saves and reads projects)
netlify.toml               Netlify settings
package.json               the storage library the function needs
```

## Deploy (choose one route)

Drag-and-drop uploading (Netlify Drop) only publishes static files, so it will not install the storage library the data function needs. Use route A or B.

### Route A: through GitHub (no software to install)

1. In GitHub, create a new **private** repository, e.g. `procurement-board`.
2. Choose **uploading an existing file**, and drag in everything in this folder, keeping the `public` and `netlify` folders. Commit.
3. In Netlify, choose **Add new project → Import an existing project → GitHub**, and pick the repository. Leave the build settings as they are: `netlify.toml` supplies them.
4. Before the first deploy finishes, or straight after it, go to **Project configuration → Environment variables** and add `VIEWER_CODE`, `OFFICER_CODE` and `ADMIN_CODE` (see "Choosing codes" below).
5. Go to **Deploys → Trigger deploy → Deploy project**, so the function picks up the codes.

### Route B: Netlify CLI (on a computer with Node.js 20 or later)

```
cd procurement-board
npm install
npx netlify-cli login
npx netlify-cli init        # create a new Netlify project for this folder
npx netlify-cli env:set VIEWER_CODE  "…"
npx netlify-cli env:set OFFICER_CODE "…"
npx netlify-cli env:set ADMIN_CODE   "…"
npx netlify-cli deploy --prod
```

## Choosing codes

- Each code must be at least 6 characters, and all three must be different. Use 10 or more characters that are hard to guess, e.g. `Cane-Rift-4821`.
- The function ignores a code shorter than 6 characters, so that role cannot sign in.
- After 30 wrong codes from one network address in 15 minutes, that address is blocked for the rest of the 15 minutes. The limit is set high because everyone in an office usually shares one address.
- To change a code, update the environment variable and redeploy. Everyone using the old code is signed out the next time the board checks for changes.

## How the codes reach the site

Netlify passes the codes to the site in two ways, and the site uses whichever arrives:

1. **At build time**: `scripts/inject-codes.mjs` runs on every deploy. It reads the three variables and stores only their SHA-256 fingerprints in `lib/codes.mjs`, never the codes themselves. The deploy log shows a line per code, e.g. `[access codes] ADMIN_CODE: found.`
2. **At runtime**: the data function reads the variables directly. Some Netlify functions don't receive environment variables at runtime, which is why route 1 exists.

After changing a code, redeploy so the build step picks it up.

## Checking the setup

Open `/api/health` on the site, for example `https://nsdcprocure.netlify.app/api/health`. It shows whether each code reaches the site, without showing the codes:

```
{"function":"running","VIEWER_CODE":"set","OFFICER_CODE":"set","ADMIN_CODE":"set","codes_all_different":true,"storage":"working"}
```

- **set** or **set (read at build time)**: working.
- **missing**: the variable reached neither the build nor the function. Check the key name, that its scopes include Builds and Functions, that it applies to Production, and that you redeployed after adding it. The deploy log's `[access codes]` lines show what the build saw.
- **too short**: the code has fewer than 6 characters.

## After going live

1. Sign in with the admin code and fill in **Stage owners**.
2. Give officers the officer code and executives the viewer code, by a private channel rather than a group chat.
3. Use **Project configuration → Domain management** to give the site a clearer address, e.g. `nsdc-procurement.netlify.app`.

## Good to know

- The name typed at sign-in is what appears in the update log. It is not checked against a staff list, so treat the log as a record of what people entered, not as a signature.
- Anyone with a code can read every project. For stronger protection, Netlify's paid plans add site-wide password protection, which can be used on top of the codes.
- Data lives in the Netlify project. Deleting the project deletes the data with it.
