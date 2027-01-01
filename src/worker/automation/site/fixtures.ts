/** Imitation account pages of the supported sites, for browser tests. Not real markup: none of these was seen on a live site. */

const doc = (body: string, head = "") => `<!doctype html><html><head><title>Careers</title><style>.offscreen{position:absolute;left:-9999px}</style>${head}</head><body>
<header><a href="/signin">Sign In</a></header><main>${body}</main></body></html>`;

const terms = `<label><input type="checkbox" id="terms" name="terms" required> I agree to the terms and conditions</label>
<label><input type="checkbox" id="news" name="news"> Send me marketing emails</label>`;

/** A plain registration form: email, password, confirm. */
export const GENERIC_CREATE = doc(`<h1>Create your account</h1>
<form method="post" action="/register">
  <label for="e">Email</label><input id="e" name="email" type="email">
  <label for="p">Password</label><input id="p" name="password" type="password">
  <label for="c">Confirm password</label><input id="c" name="confirm" type="password">
  <input class="offscreen" name="website" tabindex="-1">
  ${terms}
  <button type="submit">Create Account</button>
  <button type="button">Sign in with Google</button>
</form>
<a href="/signin">Sign in</a>`);

export const GENERIC_SIGN_IN = doc(`<h1>Sign in</h1>
<form method="post" action="/signin">
  <label for="e">Email address</label><input id="e" name="email" type="email">
  <label for="p">Password</label><input id="p" name="password" type="password">
  <button type="submit">Sign In</button>
</form>
<a href="/register">Create an account</a>`);

/** Oracle Cloud Recruiting's email-only first step. */
export const ORACLE_IDENTIFY = doc(`<h1>Apply for Software Engineer</h1>
<form method="post" action="/hcmUI/CandidateExperience/en/sites/CX_1/identify">
  <label for="e">Email Address</label><input id="e" name="primary-email" type="email">
  <label><input type="checkbox" name="terms" required> I agree with the terms and conditions</label>
  <button type="submit">Next</button>
</form>`);

export const ORACLE_CODE = doc(`<h1>Verify your identity</h1><p>We emailed a verification code to your email address.</p>
<form method="post" action="/hcmUI/CandidateExperience/en/sites/CX_1/code">
  <label for="o">Verification code</label><input id="o" name="code" inputmode="numeric" autocomplete="one-time-code">
  <button type="submit">Verify</button>
</form>`);

export const ICIMS_IDENTIFY = doc(`<h1>Welcome</h1><p>Enter your email to apply.</p>
<form method="post" action="/jobs/12/login">
  <label for="email">Email</label><input id="email" name="email" type="email">
  <input type="submit" value="Next">
</form>`);

export const ICIMS_CREATE = doc(`<h1>Create a password</h1>
<form method="post" action="/jobs/12/register">
  <label for="email">Email</label><input id="email" name="email" type="email">
  <label for="pw">Password</label><input id="pw" name="password" type="password" maxlength="16">
  <label for="pw2">Re-enter password</label><input id="pw2" name="password2" type="password" maxlength="16">
  <button type="submit">Register</button>
</form>`);

export const ICIMS_SIGN_IN = doc(`<h1>Welcome back</h1>
<form method="post" action="/jobs/12/password">
  <label for="email">Email</label><input id="email" name="email" type="email">
  <label for="pw">Password</label><input id="pw" name="password" type="password">
  <button type="submit">Log In</button>
</form>`);

export const APPLICATION = doc(`<h1>Software Engineer</h1><form>
  <label for="f">First Name</label><input id="f" name="first" required>
  <label for="l">Last Name</label><input id="l" name="last" required>
  <label for="m">Email</label><input id="m" name="mail" type="email" required>
  <button type="submit">Submit Application</button></form>`);

export const CHECK_EMAIL = doc(`<p>Thanks. Check your email to continue.</p>`);
export const page = doc;
