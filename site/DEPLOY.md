# lab.guardianaudits.com

The Solidity Lab is served as a static site built from this repo's markdown, in place of GitBook.
`SUMMARY.md` is still the table of contents, and every page keeps the URL GitBook gave it
(`/encyclopedia-of-solidity-attack-vectors/reentrancy`, no trailing slash).

```sh
cd site
npm ci
npm run build     # site/dist/ and site/amplify-rules.json
npm run preview   # http://localhost:4321, same URL rules as Amplify
```

Hosting: AWS Amplify app `SolidityLab`, id `d3bpomh8tu6shh` (us-east-1, manual deploys, branch `main`). After editing any
page, publish with:

```sh
APP_ID=d3bpomh8tu6shh ./deploy.sh
```

What the build does to GitBook's markup:

- `{% hint %}` becomes a callout; `{% embed %}` of an X post becomes an X embed with a plain link fallback;
  `{% content-ref %}` becomes a card linking the page; front-matter `description` shows under the title.
- Links to `.md` files and folders become page URLs. Images are copied to `dist/` at their repo paths.
- One line is left off the site (`OMIT_LINES` in `build.mjs`): a finding reference on the Interfaces page
  to a client Guardian doesn't name in public.

Amplify rules (`amplify-rules.json`): `/<page>` is served from `/<page>/index.html` with a 200,
`/<page>/` answers a 301 to `/<page>`, and any path with no file gets `404.html` with a 404 status.
