# NetPulse project instructions

- Keep `Install.txt` current whenever installation steps, prerequisites,
  environment variables, database setup, deployment commands, authentication
  requirements, or operational procedures change.
- Review `Install.txt` as part of every relevant implementation and update it
  in the same change when its instructions would otherwise become outdated.
- Never place real passwords, database credentials, session secrets, or other
  private values in `Install.txt`; use clearly labeled placeholders instead.

## Interface design

- NetPulse is a desktop web application. Design for desktop browsers only.
  Phone-specific interfaces and deliverables are outside the project scope.
- Use Sapphire Slate — Signature Edition 02 for NetPulse pages. Follow
  `NetPulse_Sapphire_Slate_23_Pages.html` for palette and surface treatments.
  Reuse the tokens in `public/styles.css` and components in `views/partials/`.
- Preserve existing layout and text metrics. Use the shared Open Sans and
  Liberation Mono field styles. Intrinsically sized interface text and metrics
  use Inter and IBM Plex Mono. Use Lucide outline icons from the shared sprite.
