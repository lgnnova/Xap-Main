function loadStylesheet(href, id) {
  if (document.getElementById(id)) return;
  const link = document.createElement("link");
  link.id = id;
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

function getRouteId(segment) {
  const parts = window.location.pathname.split("/").filter(Boolean);
  const idx = parts.indexOf(segment);
  if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
  return null;
}

async function loadTopbar() {
  try {
    loadStylesheet("/css/global.css", "xap-global-css");
    loadStylesheet("/css/overrides.css", "xap-overrides-css");

    const res = await fetch("/topbar.html");
    if (res.ok) {
      const html = await res.text();
      const existing = document.getElementById("topbar");
      if (existing) existing.remove();
      const wrapper = document.createElement("div");
      wrapper.innerHTML = html;
      document.body.prepend(wrapper);

      if (!document.querySelector(".bg-ambient")) {
        const ambient = document.createElement("div");
        ambient.className = "bg-ambient";
        ambient.setAttribute("aria-hidden", "true");
        document.body.prepend(ambient);
      }
    }
  } catch (err) {
    console.error("Topbar load failed:", err);
  }
}

function toast(type, title, body) {
  const wrap = document.getElementById("toastWrap") || (() => {
    const el = document.createElement("div");
    el.id = "toastWrap";
    el.className = "toast-wrap";
    document.body.appendChild(el);
    return el;
  })();

  const t = document.createElement("div");
  t.className = "toast";
  const safeTitle = title ?? (type === "ok" ? "Done" : "Notice");
  const safeBody = body ?? "";

  t.innerHTML = `
    <div class="t-title">${safeTitle}</div>
    ${safeBody ? `<div class="t-body">${safeBody}</div>` : ""}
  `;

  wrap.appendChild(t);

  setTimeout(() => {
    t.style.opacity = "0";
    t.style.transition = "opacity 180ms ease-out";
    setTimeout(() => t.remove(), 220);
  }, 2600);
}

function setMessage(el, ok, msg) {
  if (!el) return;
  el.classList.remove("ok", "err");
  el.classList.add(ok ? "ok" : "err");
  el.textContent = msg;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function postJSON(url, data) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  return { ok: res.ok, status: res.status, json: await res.json() };
}

async function initSessionPill() {
  const pill = document.getElementById("sessionPill");
  const txt = document.getElementById("sessionText");
  if (!pill || !txt) return;


  try {
    const res = await fetch("/api/me");
    const data = await res.json();

    if (data.loggedIn) {
      pill.classList.add("loggedin", "pill");
      txt.textContent = "Logged in";

      const profileLink = document.getElementById("profileLink");
      if (profileLink) profileLink.href = `/player/${data.userId}`;
    } else {
      pill.classList.remove("loggedin");
      pill.classList.add("pill");
      txt.textContent = "Guest";
    }
  } catch {
    txt.textContent = "Offline";
  }
}

function initAuthForms() {
  const messageDiv = document.getElementById("message");

  const registerForm = document.getElementById("registerForm");
  if (registerForm) {
    registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = registerForm.querySelector("button[type='submit']");
      if (btn) {
        btn.disabled = true;
        btn.classList.add("loading");
      }

      if (messageDiv) setMessage(messageDiv, true, "Creating account…");

      const formData = new FormData(registerForm);
      const payload = Object.fromEntries(formData);

      try {
        const result = await postJSON("/api/register", payload);
        if (result.ok && result.json.success) {
          if (messageDiv) setMessage(messageDiv, true, "Registered! Redirecting…");
          toast("ok", "Welcome", "Account created.");
          setTimeout(() => (window.location.href = "/"), 900);
        } else {
          if (messageDiv) setMessage(messageDiv, false, "Error: " + (result.json.error || "Could not register."));
          toast("err", "Could not register", result.json.error || "Unknown error");
        }
      } catch {
        if (messageDiv) setMessage(messageDiv, false, "Network error.");
        toast("err", "Network error", "Try again.");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.classList.remove("loading");
        }
      }
    });
  }

  const loginForm = document.getElementById("loginForm");
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = loginForm.querySelector("button[type='submit']");
      if (btn) {
        btn.disabled = true;
        btn.classList.add("loading");
      }

      if (messageDiv) setMessage(messageDiv, true, "Logging in…");

      const formData = new FormData(loginForm);
      const payload = {
        usernameOrEmail: formData.get("usernameOrEmail") || formData.get("username") || formData.get("email"),
        password: formData.get("password")
      };

      try {
        const result = await postJSON("/api/login", payload);
        if (result.ok && result.json.success) {
          if (messageDiv) setMessage(messageDiv, true, "Logged in! Redirecting…");
          toast("ok", "Welcome back", result.json.username || "User");
          setTimeout(() => (window.location.href = "/"), 900);
        } else {
          if (messageDiv) setMessage(messageDiv, false, "Error: " + (result.json.error || "Invalid credentials."));
          toast("err", "Login failed", result.json.error || "Invalid credentials");
        }
      } catch {
        if (messageDiv) setMessage(messageDiv, false, "Network error.");
        toast("err", "Network error", "Try again.");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.classList.remove("loading");
        }
      }
    });
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadTopbar();
  await initSessionPill();
  initAuthForms();
});
