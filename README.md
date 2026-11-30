# SAA-C03 Exam Simulator

Static website (GitHub Pages) with login, question bank and statistics stored in Supabase.

```
site/                 the website (this folder is what GitHub Pages publishes)
  config.js           Supabase URL + publishable key (fill in)
supabase/schema.sql   database tables and access rules
tools/extract.py      PDF -> data/questions.json
tools/upload_questions.py   data/questions.json -> Supabase
data/                 extracted questions (git-ignored, never published)
```

The PDF, `data/` and `questions.json` are in `.gitignore`. Questions only exist in Supabase and
are returned only to signed-in users.

## One-time setup

### 1. Supabase project
1. Create a free account at https://supabase.com and a new project (pick a region near you, e.g. Frankfurt).
2. **SQL Editor > New query**: paste the contents of `supabase/schema.sql` and click **Run**.
3. **Authentication > Users > Add user > Create new user**: enter your email and a password,
   tick **Auto Confirm User**.
4. **Authentication > Sign In / Providers**: turn off **Allow new users to sign up**, so nobody else
   can create an account. To add someone later, create them the same way as in step 3.

### 2. Upload the questions
In **Project Settings > API Keys** copy the **secret** key (`sb_secret_...`, or the legacy
`service_role` key). Then, from this folder:

```
python tools\upload_questions.py
```

It asks for the project URL and the secret key (hidden input). The secret key bypasses all
access rules: don't save it in any file.

### 3. Configure the site
Edit `site/config.js` with the project URL and the **publishable** key (`sb_publishable_...`,
or the legacy `anon` key). This key is designed to be public; the access rules in `schema.sql`
protect the data.

Test locally with `start.bat`, then sign in.

### 4. Publish on GitHub Pages
1. Create a GitHub repository (public is fine, the questions are not in it) and push this folder:
   ```
   git init
   git add .
   git commit -m "SAA-C03 exam simulator"
   git branch -M main
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
   Before the first push, check that `git status` doesn't list the PDF or `data/`.
2. In the repository: **Settings > Pages > Build and deployment > Source: GitHub Actions**.
   The workflow in `.github/workflows/pages.yml` publishes `site/` on every push to `main`.
3. The site will be at `https://<you>.github.io/<repo>/`.
4. Optional: in Supabase **Authentication > URL Configuration**, set **Site URL** to that address
   (used in password-reset emails).

## Notes
- Free Supabase projects pause after 1 week without activity. The site then shows a loading
  error: open the Supabase dashboard, click **Restore/Resume**, and reload. No data is lost.
- An exam in progress is kept in the browser where you started it. Finished exams are saved to
  Supabase, so statistics are the same on every device. If saving fails (offline, project paused),
  the result page shows a **Retry** button and the exam is retried on the next sign-in.
- If you replace the PDF: `python tools\extract.py`, then `python tools\upload_questions.py`.
