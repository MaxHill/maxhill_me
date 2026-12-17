import type {
  PasswordChangeError,
  PasswordConfig,
  PasswordLoginError,
  PasswordRegisterError,
} from "@openauthjs/openauth/provider/password";
import { roundTrip, signature } from "./art";
import { pageCss } from "./page-css";

type PageError = PasswordLoginError | PasswordRegisterError | PasswordChangeError;

const ERRORS: Record<PageError["type"], string> = {
  email_taken: "There is already an account with this email.",
  invalid_code: "That code is not right.",
  invalid_email: "That email is not valid.",
  invalid_password: "That password is not right.",
  password_mismatch: "The passwords do not match.",
  validation_error: "That password does not meet the requirements.",
};

function escape(value: unknown): string {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => `&#${c.charCodeAt(0)};`,
  );
}

function errorMessage(error?: PageError): string {
  if (!error) {
    return "";
  }
  const text = (error.type === "validation_error" && error.message) || ERRORS[error.type];
  return `<p class="error-message" role="alert">${escape(text)}</p>`;
}

type Field = {
  label: string;
  name: string;
  type?: string;
  value?: unknown;
  autocomplete?: string;
  autofocus?: boolean;
};

/** Numbered inputs, like the panels on the site: "01 Email", "02 Password". */
function fields(list: Field[]): string {
  return list
    .map((field, i) => {
      const attributes = [
        `type="${field.type ?? "text"}"`,
        `name="${field.name}"`,
        "required",
        field.value ? `value="${escape(field.value)}"` : "",
        field.autocomplete ? `autocomplete="${field.autocomplete}"` : "",
        field.autofocus ? "autofocus" : "",
        field.name === "code" ? 'inputmode="numeric" minlength="6" maxlength="6"' : "",
      ];
      return `<label class="field">
        <span class="field-label"><span class="number">${String(i + 1).padStart(2, "0")}</span>
        ${field.label}</span>
        <input ${attributes.filter(Boolean).join(" ")}>
      </label>`;
    })
    .join("");
}

const email = (value?: unknown, autofocus = true): Field => ({
  label: "Email",
  name: "email",
  type: "email",
  value,
  autocomplete: "email",
  autofocus,
});
const password = (name: string, label: string, autocomplete: string): Field => ({
  label,
  name,
  type: "password",
  autocomplete,
});
const code = (): Field => ({
  label: "Code",
  name: "code",
  autocomplete: "one-time-code",
  autofocus: true,
});

type Page = {
  /** True on the steps that email a code: they show the round trip. */
  reply?: boolean;
  command: string;
  title: string;
  text?: string;
  form: string;
  links?: string[];
  status?: number;
};

function page(options: Page): Response {
  const { reply = false, command, title, text, form, links = [], status = 200 } = options;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · maxhill.me</title>
  <link rel="icon" href="https://maxhill.me/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/assets/style.css">
  <style>${pageCss}</style>
</head>
<body>
  <header class="bar"><a href="https://maxhill.me">maxhill.me</a><span>/auth</span></header>
  <main class="auth">
    <div class="art"><canvas class="dither" aria-hidden="true"></canvas></div>
    <section class="pane" aria-labelledby="title">
      <p class="label">${command}</p>
      <h1 id="title">${title}</h1>
      ${text ? `<p class="text">${text}</p>` : ""}
      ${form}
      ${links.length ? `<nav class="links">${links.join("")}</nav>` : ""}
    </section>
  </main>
  <script type="module">
    import { startDither } from "/assets/dither.js";
    const shape = ${(reply ? roundTrip : signature).toString()};
    startDither(document.querySelector("canvas.dither"), shape);
  </script>
</body>
</html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

function postForm(action: string | null, body: string, error?: PageError): string {
  const hidden = action ? `<input type="hidden" name="action" value="${action}">` : "";
  return `<form class="form" method="post">${hidden}${errorMessage(error)}${body}
    <button class="button">Continue</button></form>`;
}

const link = (href: string, text: string) => `<a href="${href}">${text}</a>`;

type PagesInput = Pick<PasswordConfig, "sendCode" | "validatePassword">;
type Handler<K extends "login" | "register" | "change"> = PasswordConfig[K];

const login: Handler<"login"> = async (_req, data, error) =>
  page({
    command: "$ auth --login",
    title: "Sign in",
    form: postForm(
      null,
      fields([
        email(data?.get("email"), error?.type !== "invalid_password"),
        {
          ...password("password", "Password", "current-password"),
          autofocus: error?.type === "invalid_password",
        },
      ]),
      error,
    ),
    links: [link("register", "Create account"), link("change", "Forgot password")],
    status: error ? 401 : 200,
  });

const register: Handler<"register"> = async (_req, state, data, error) =>
  state.type === "start"
    ? page({
            command: "$ auth --register",
        title: "Create account",
        form: postForm(
          "register",
          fields([
            email(data?.get("email")),
            password("password", "Password", "new-password"),
            password("repeat", "Repeat password", "new-password"),
          ]),
          error,
        ),
        links: [link("authorize", "Sign in instead")],
      })
    : page({
        reply: true,
        command: "$ auth --verify",
        title: "Check your email",
        text: `We sent a 6-digit code to ${escape(state.email)}.`,
        form: postForm("verify", fields([code()]), error),
        links: [link("authorize", "Sign in instead")],
      });

const change: Handler<"change"> = async (_req, state, data, error) => {
  const status = error ? 400 : 200;
  if (state.type === "start") {
    return page({
        command: "$ auth --reset",
      title: "Reset password",
      text: "We will email you a code.",
      form: postForm("code", fields([email(data?.get("email"))]), error),
      links: [link("authorize", "Back to sign in")],
      status,
    });
  }
  if (state.type === "code") {
    const resend = `<form method="post"><input type="hidden" name="action" value="code">
      <input type="hidden" name="email" value="${escape(state.email)}">
      <button class="link-button">Send a new code</button></form>`;
    return page({
      reply: true,
      command: "$ auth --verify",
      title: "Check your email",
      text: `We sent a 6-digit code to ${escape(state.email)}.`,
      form: postForm("verify", fields([code()]), error),
      links: [link("authorize", "Back to sign in"), resend],
      status,
    });
  }
  return page({
    command: "$ auth --reset",
    title: "New password",
    form: postForm(
      "update",
      fields([
        { ...password("password", "Password", "new-password"), autofocus: true },
        password("repeat", "Repeat password", "new-password"),
      ]),
      error,
    ),
    status,
  });
};

/** The password provider's pages, in the maxhill.me design. */
export function PasswordPages(input: PagesInput): PasswordConfig {
  return { ...input, login, register, change };
}
