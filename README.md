# Math contest site

A website for running online math contests: **guts rounds**, **team rounds** and **individual rounds**.
Everything is managed on the site itself — there is no Google Sheet behind it any more.

- Participants make an account (name, username, password), form teams with a team code, and enter contests.
- Organizers use a password-protected admin page (`/admin`) to create contests, write or import problems
  (LaTeX, images, Asymptote), watch the contest, correct grades, publish results and send them to Google Sheets.
- It runs on **Vercel** (free Hobby plan) with a **Postgres** database (free Neon plan from the Vercel Marketplace).

---

## 1. Put it online (about 15 minutes, done once)

You need a GitHub account and a Vercel account (sign up at vercel.com with your GitHub account).

### Step 1 — Put the code on GitHub

1. On github.com press **+ → New repository**. Name it anything (for example `contests`). Choose **Private**. Create it.
2. On the new repository's page click **uploading an existing file**.
3. Unzip the download. Open the unzipped folder, select **everything inside it** (`api`, `public`, `server`,
   `test`, `tools`, `package.json`, `package-lock.json`, `vercel.json`, `README.md`, `.gitignore`) and drag it into the page.
   `package.json` must end up at the top level of the repository, not inside another folder.
4. Press **Commit changes**.

Use a **new** repository. Your old site (`guts.github.io`) keeps working untouched until you decide to retire it.

### Step 2 — Deploy on Vercel

1. On vercel.com: **Add New… → Project**, then **Import** the repository you just made.
2. Leave every build setting as it is (framework preset "Other").
3. Open **Environment Variables** on that same screen and add one:
   - Name: `ADMIN_PASSWORD`
   - Value: the password you want for the admin page. Make it long (a few random words). Anyone who has it controls the contest.
4. Press **Deploy**.

### Step 3 — Add the database

1. In the Vercel project open the **Storage** tab → **Create Database** → **Neon** (Serverless Postgres) → **Free** plan.
   Any region near you is fine.
2. When asked, **connect it to this project** (leave the environment-variable prefix empty).
3. Go to **Deployments**, open the **⋯** menu of the newest deployment and choose **Redeploy**.

The site creates its own tables the first time it runs. You never need to open the database.

### Step 4 — First login

1. Open `https://YOUR-PROJECT.vercel.app/admin` and log in with your `ADMIN_PASSWORD`.
   (If something from steps 2–3 is missing, this page tells you exactly what.)
2. Go to **Settings** and fill in the site name, your name (or club) and a contact email address.
   These appear on the privacy page.
3. Note the **registration code** shown under Contests — participants need it to sign up.

To change the admin password later: change `ADMIN_PASSWORD` in Vercel → Settings → Environment Variables, then redeploy.

To update the site later: upload changed files to the GitHub repository; Vercel redeploys by itself.

---

## 2. Running a contest

1. **Contests → New contest.** Give it a title and pick the format (it cannot be changed later; make another contest instead).
2. **Setup tab.** Set the size and time, the start time, who may see results, and the fair-play options. Save.
3. **Problems tab.** Type the problems (the right-hand side shows what participants will see), or press
   **Import problems…** and paste LaTeX or spreadsheet rows.
4. Switch on **Open to participants** (Setup tab) when the contest should appear on the participants' home page.
5. Send participants the site address and the registration code. They sign up, create or join a team
   (the captain shares the 6-character team code), and press **Enter** on the contest.
6. The contest starts by itself at the start time. Everyone's clock runs from the server.
   You can also press **Start in 1 minute**, **Add 5 minutes** or **End now**.
7. Afterwards: check grades under **Participants & grades**, publish under **Results & export**.

Do a rehearsal first: make a small contest, enter it with a test account in a second browser, then use
**Setup → Remove all participants and answers**.

### The three formats

| | Guts round | Team round | Individual round |
|---|---|---|---|
| Who plays | teams | teams | each person alone |
| Shape | Y rounds of X problems; submitting a round locks it and opens the next | one page of N problems | one page of N problems |
| You set | rounds, problems per round, minutes | problems, minutes | problems, minutes |
| Answers shared between teammates' devices | yes, live | yes, live | no — nobody sees anyone else's answers |
| Live leaderboard | yes (can be switched off) | no | no |
| Results afterwards | your choice per contest | your choice per contest | your choice per contest |

For every contest you choose whether results are shown **never**, **automatically when it ends**, or **when you publish them**,
and what they include: the ranking, each participant's own right/wrong marks, and optionally the correct answers and solutions.
You also choose whether the ranking is visible only to logged-in participants or to anyone with the link.

When time runs out, answers that were typed but not submitted are collected and graded automatically, even if every
device was closed.

### Writing problems

- Math goes between `$…$` (inline) or `$$…$$` / `\[…\]` (displayed). `\textbf`, `\emph`, `itemize`, `enumerate`,
  `center` and line breaks work as in LaTeX. The halloweenmath symbols from the old site still work.
- **Accepted answers:** type the answer; separate several accepted spellings with `|` (for example `\frac{1}{2}|0.5`).
  Grading works as on the old site: `\frac{1}{2}`, `\dfrac12` and `1/2` are the same, `\pi` and `pi` are the same,
  `2\sqrt{5}` and `2\sqrt5` are the same, spaces and `$` are ignored. It does **not** do arithmetic: `2/4` is not `1/2`
  unless you list it. Use **Test an answer** under each problem to check.
- **Figures:** upload an image (PNG, JPEG, GIF, WebP, SVG — large pictures are shrunk automatically), paste SVG code, or give an `https://` link.
- **Asymptote:** press **Asymptote…**, paste the code, press **Draw it**. Browsers cannot run Asymptote, so the code is sent
  to the Asymptote project's public server (`asymptote.ualberta.ca`) and the finished drawing is stored with the problem.
  Participants never contact that server. If it is unavailable, run `asy -f svg figure.asy` on your computer and upload the SVG.
  To use a different Asymptote server, set the environment variable `ASYMPTOTE_URL`.
- **Import from LaTeX:** problems are found as `\begin{problem}…\end{problem}`, `\item` entries, "Problem 3." lines or paragraphs.
  Inside a problem: `\answer{42}` or a line `% answer: 42`, `\points{5}`, `\begin{solution}…\end{solution}`, `[asy]…[/asy]`.
  A line `% round 2` starts the next round of a guts contest.
- **Import from the old Google Sheet:** copy the rows of its *Problems* tab (with the header row) and paste them under
  **Import problems… → From a spreadsheet**.

### Accounts and teams

Under **Settings → Who can create accounts** choose one:

- **People sign up themselves with a registration code** (the default) — only people you give the code to can register.
- **Only I create accounts** — use **People → Add people** to create accounts in bulk (one name per line, optionally
  username, password, team, email). You get a list of usernames and passwords to hand out.
- **Anyone can sign up** — not recommended for contests with children.

Every account has a name; you can ask for "first name and last initial" instead of full names with the name hint in Settings.
Email is off by default. Team membership is frozen while a team is in a running contest.

### Getting results into Google Sheets

Each contest's **Results & export** tab offers five ways, all with the same tables
(scores, answers, answers one-per-row, submissions, roster, and optionally the integrity tables):

1. **Copy and paste** — press Copy, open a sheet, paste into cell A1.
2. **Excel workbook** — one `.xlsx` file with a tab per table; open it with Google Sheets (File → Import) or Excel.
3. **CSV files** — one file per table.
4. **`=IMPORTDATA(…)` formulas** — the sheet fetches the table from the site by itself.
5. **Apps Script** — a short script that adds a "Refresh results" menu to your sheet.

Ways 4 and 5 use a secret *spreadsheet key* instead of your admin password. Switch it on in Settings; making a new key
cuts off every old link. Treat sheets that use those links as private.

---

## 3. Fair play: what the site does and does not do

Per contest you can switch on (Setup → Fair play; presets Off / Standard / Strict):

- **Recording integrity events:** leaving the page (another tab, window or program, with how long), copy / cut /
  right-click on problems, pastes into answer boxes (length only), print / screenshot / developer-tools shortcuts,
  window much smaller than the screen, a second display, page reloads, long silences from the page,
  which devices an account used and whether two accounts shared one.
- **Block copying** of problem text, and printing.
- **Watermark** with the participant's name behind every problem.
- **Require fullscreen**, with **keyboard lock** in Chrome and Edge.
- **Hide problems while the window is not active.**
- **Different problem order for everyone** (team and individual rounds).
- After the contest the **Integrity tab** shows a level per person (clear / low / medium / high) with the reasons in words,
  a timeline, every event, and pairs of entries with several identical wrong answers.

Limits you should know about:

- No website can see a second phone, a calculator on the desk, or another person in the room.
- A video call, a notification or a weak connection produces the same events as looking something up.
  The report is a list of things worth asking about — never proof. Talk to the participant first.
- The site deliberately does **not** record screens, cameras, microphones or keystrokes. For stronger supervision,
  have participants join a video call and share their screen with a human proctor.

---

## 4. Privacy and children (please read — this is not legal advice)

The site is built for participants who are minors, so it collects as little as possible:

- **Stored:** name, username, password (as a one-way hash, never readable), optional email, team, contest answers,
  the integrity events listed above, and the device type (for example "Chrome/Windows").
- **Not stored:** screen contents, camera, microphone, keystrokes, clipboard contents, location, raw network addresses.
  There are no ads, no analytics and no requests to other companies from participants' browsers.
- Participants see what is recorded before they enter a contest and must agree; the **privacy page** (`/privacy`)
  is written from your settings and includes a **permission form for parents to print and sign**.
- Integrity records are deleted automatically 30 days after a contest ends, and unused accounts after a year
  (both adjustable in Settings). **Settings → Delete all participants** wipes everything at the end of a season.

What you still have to do yourself:

- **Children under 13 (United States, COPPA):** get a parent's or guardian's permission **before** the child gets an account.
  The simplest safe routes: (a) collect the signed permission form, then give the family the registration code; or
  (b) set sign-up to "Only I create accounts" and create the accounts yourself after you have the forms.
  Keep the forms. Honour requests from parents to see, correct or delete their child's information (People → Edit / Delete).
- **Other countries** have similar rules with different ages (for example 13–16 under the GDPR in Europe).
- If the contest is run **by or for a school**, ask the school which rules and approvals apply.
- Fill in the organizer name and contact in Settings so the privacy page says who is responsible.
- Keep the ranking visible to "only people who took part" unless you have permission to publish names.
- Keep exported sheets — especially the integrity tables — private.

I am not a lawyer and cannot promise that this makes your contest compliant everywhere. If the contest is large,
charges fees, or is run by an organization, have someone qualified look at it.

---

## 5. Good to know

- **Vercel's free plan** is for personal, non-commercial projects and has monthly usage limits. A contest of a few dozen
  people for a few hours is far below them. If a limit is ever reached, Vercel pauses the site, so check the usage page
  before a big event.
- **Phones and tablets** work. Fullscreen is not available on iPhones; those participants are let through and marked.
- **Clocks:** start and end times are decided by the server, so a wrong clock on someone's computer does not matter.
- **Lost password:** People → Edit → Reset password gives a new one to pass on.
- **Environment variables:** `ADMIN_PASSWORD` (required). The database variable (`DATABASE_URL`) is added by Vercel when
  you connect Neon. Optional: `ASYMPTOTE_URL`, `SESSION_SECRET`.

## 6. For developers

```
api/contest.js      the one serverless function (everything goes through /api/contest)
server/             its code: accounts, contests, play, grading, integrity, exports, admin, database
public/             the pages: index (participants), leaderboard, privacy, admin; KaTeX is in public/vendor
tools/dev-server.js runs the site locally
test/               backend tests (node --test)
```

Run locally (needs Node 20 or newer and any Postgres database):

```
npm install
DATABASE_URL=postgres://user:pass@localhost:5432/contest ADMIN_PASSWORD=secret npm run dev
```

Run the tests (each test file creates and drops its own database on the given server):

```
TEST_PG_ADMIN=postgres://user:pass@localhost:5432/postgres npm test
```

KaTeX (in `public/vendor/katex`) is under the MIT license; see the LICENSE file in that folder.
