import session from "express-session";
import express, { Request, Response, NextFunction } from "express";
import bcrypt from "bcrypt";
import crypto from "crypto";
import { pool, initDb } from "./db";

declare module "express-session" {
  interface SessionData {
    userId?: number;
    currentServerId?: string;
  }
}

const app = express();
const PORT = 3000;

app.locals.env = process.env.NODE_ENV ?? "development";

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use(
  session({
    secret: "xap-secret",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax"
    }
  })
);

app.use(express.static("public"));

// Logger żądań HTTP
app.use((req: Request, _res: Response, next: NextFunction) => {
  console.log(`\n[${new Date().toISOString()}] ➡️  ŻĄDANIE: ${req.method} ${req.originalUrl}`);
  console.log(`| User-Agent: ${req.headers["user-agent"]}`);
  console.log(`| Aktywna sesja (userId): ${req.session?.userId ?? "BRAK SESJI"}`);
  next();
});

app.get("/", (req: Request, res: Response) => {
  res.sendFile("index.html", { root: "public" });
});

// === ROBLOX SHARD MATCHMAKER ===
interface GameServerInstance {
  id: string;
  ip: string;
  port: number;
  currentPlayers: number;
  maxPlayers: number;
}

const activeGameServers: GameServerInstance[] = [
  { id: "localhost-shard-01", ip: "127.0.0.1", port: 10567, currentPlayers: 0, maxPlayers: 12 }
];

app.post("/api/matchmake", (req: Request, res: Response) => {
  console.log("[Matchmaker] 📡 Uruchamianie procedury przydzielania serwera...");

  if (!req.session.userId) {
    console.log("[Matchmaker] Denied: no active session.");
    return res.status(401).json({ success: false, error: "You need to be logged in." });
  }

  const availableServer = activeGameServers.find(srv => srv.currentPlayers < srv.maxPlayers);

  if (!availableServer) {
    console.log("[Matchmaker] ❌ Brak wolnych miejsc na shardach.");
    return res.status(503).json({ success: false, error: "Wszystkie serwery są pełne." });
  }

  availableServer.currentPlayers += 1;
  req.session.currentServerId = availableServer.id;
  
  console.log(`[Matchmaker] ✅ Przydzielono gracza (ID: ${req.session.userId}) do [${availableServer.id}]. Stan: ${availableServer.currentPlayers}/${availableServer.maxPlayers}`);

  return req.session.save(() => {
    res.json({
      success: true,
      ip: availableServer.ip,
      port: availableServer.port,
      serverId: availableServer.id
    });
  });
});

// === ROBLOX SHARD LEAVE / DISCONNECT ===
app.post("/api/matchmake/leave", (req: Request, res: Response) => {
  console.log("[Matchmaker] Leave instance request received...");

  if (!req.session.userId) {
    return res.status(401).json({ error: "You need to be logged in." });
  }

  const serverId = req.session.currentServerId;
  const activeServer = activeGameServers.find(srv => srv.id === serverId) || activeGameServers.find(srv => srv.currentPlayers > 0);

  if (activeServer) {
    activeServer.currentPlayers -= 1;
    if (activeServer.currentPlayers < 0) activeServer.currentPlayers = 0;
    
    console.log(`[Matchmaker] 📉 Gracz (ID: ${req.session.userId}) opuścił instancję [${activeServer.id}]. Nowy stan: ${activeServer.currentPlayers}/${activeServer.maxPlayers}`);
    
    req.session.currentServerId = undefined;
    return req.session.save(() => {
      res.json({ success: true, currentPlayers: activeServer.currentPlayers });
    });
  }

  return res.json({ success: false, message: "Serwer był pusty." });
});

// === SESSION CHECK (/api/me) Z DEWELOPERSKIM AUTO-LOGOWANIEM DLA GODOTA ===
app.get("/api/me", (req: Request, res: Response) => {
  console.log("[API/ME] 🔍 Sprawdzanie stanu sesji połączenia...");

  const userAgent = req.headers["user-agent"] ?? "";

  // Tylko jeśli sesja naprawdę nie ma przypisanego userId:
  // - Godot dostaje auto-login
  // - przeglądarka/normalny klient nie może nadpisać aktywnej sesji
  if (!req.session.userId && userAgent.includes("GodotEngine")) {
    console.log("[API/ME] 🛠️ Wykryto silnik Godot. Automatyczne logowanie deweloperskie na ID: 1");
    req.session.userId = 1; // Logujemy na konto developerskie Xap
  }

  if (!req.session.userId) {
    console.log("[API/ME] 👤 Użytkownik niezalogowany. Zwracam stan false.");
    return res.json({ loggedIn: false });
  }

  console.log(`[API/ME] 🎉 Sesja zatwierdzona dla ID: ${req.session.userId}`);
  return res.json({ loggedIn: true, userId: req.session.userId });
});

// === REGISTER ===
app.post("/api/register", async (req: Request, res: Response) => {
  let { username, email, password } = req.body as {
    username?: string;
    email?: string;
    password?: string;
  };

  if (!username || !password) return res.status(400).json({ error: "Missing required fields" });

  // Username rules:
  // - only letters, numbers, underscore
  // - no spaces
  // - no special characters
  // - length: 3..32
  // - case-INSENSITIVE for uniqueness (Xap = xAP = XAP)
  const usernameLower = username.trim().toLowerCase();
  const usernameOk = /^[A-Za-z0-9_]{3,32}$/.test(usernameLower);
  if (!usernameOk) {
    return res.status(400).json({ error: "Invalid username. Use 3-32 chars: A-Z, a-z, 0-9, underscore." });
  }

  const emailCanonical = email ? String(email).trim().toLowerCase() : null;

  // Check for existing username (case-insensitive) and email (case-insensitive, if provided)
  try {
    let existing;
    if (emailCanonical) {
      existing = await pool.query(
        `SELECT username, email
         FROM players
         WHERE lower(username) = $1
            OR (email IS NOT NULL AND lower(email) = $2)
         LIMIT 1`,
        [usernameLower, emailCanonical]
      );
    } else {
      existing = await pool.query(
        `SELECT username FROM players WHERE lower(username) = $1 LIMIT 1`,
        [usernameLower]
      );
    }

    if ((existing.rowCount ?? 0) > 0) {
      const row = existing.rows[0];
      if (row.username && row.username.toLowerCase() === usernameLower) {
        return res.status(400).json({ error: "Username taken" });
      }
      if (row.email && emailCanonical && row.email.toLowerCase() === emailCanonical) {
        return res.status(400).json({ error: "Email taken" });
      }
    }

    const hash = await bcrypt.hash(password, 10);
    
    // Generate email verification token if email provided
    let verificationToken = null;
    if (emailCanonical) {
      verificationToken = crypto.randomBytes(32).toString('hex');
    }

    const result = await pool.query(
      "INSERT INTO players (username, email, email_verified, email_verification_token, password_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id",
      [usernameLower, emailCanonical, false, verificationToken, hash]
    );

    // Send verification email if email was provided
    if (emailCanonical && verificationToken) {
      const verificationUrl = `http://localhost:${PORT}/verify-email?token=${verificationToken}`;
      console.log(`[Email Verification] Token generated for ${emailCanonical}: ${verificationUrl}`);
      // In production, you would send an actual email here
      // For now, we log the verification URL to the console
    }

    // Regenerate to avoid stale session values when switching accounts quickly
    req.session.regenerate((regenErr) => {
      if (regenErr) {
        console.error("[Rejestracja] ❌ regenerate failed:", regenErr);
        return res.status(500).json({ error: "Server error" });
      }

      req.session.userId = result.rows[0].id;

      req.session.save(() => {
        res.json({ success: true, playerId: result.rows[0].id });
      });
    });
  } catch (err: any) {
    console.error("[Rejestracja] ❌ Błąd:", err);
    if (err.code === "23505") return res.status(400).json({ error: "Username or email taken" });
    res.status(500).json({ error: "Server error" });
  }
});

// === LOGIN ===
app.post("/api/login", async (req: Request, res: Response) => {
  const { usernameOrEmail, password } = req.body;
  if (!usernameOrEmail || !password) return res.status(400).json({ error: "Missing fields" });

  try {
    const loginId = String(usernameOrEmail).trim().toLowerCase();
    // Case-insensitive username lookup, or case-insensitive email lookup
    const result = await pool.query(
      `SELECT id, username, password_hash, email
       FROM players
       WHERE lower(username) = $1
          OR (email IS NOT NULL AND lower(email) = $1)`,
      [loginId]
    );

    if (result.rowCount === 0) return res.status(400).json({ error: "Invalid credentials" });

    const player = result.rows[0];
    const match = await bcrypt.compare(password, player.password_hash);
    if (!match) return res.status(400).json({ error: "Invalid credentials" });

    // Regenerate to avoid stale session values when switching accounts quickly
    req.session.regenerate((regenErr) => {
      if (regenErr) {
        console.error("[Logowanie] ❌ regenerate failed:", regenErr);
        return res.status(500).json({ error: "Server error" });
      }

      req.session.userId = player.id;

      req.session.save(() => {
        console.log(`[Logowanie] ✅ Zalogowano pomyślnie! ID: ${player.id}`);
        res.json({ success: true, playerId: player.id, username: player.username });
      });
    });
  } catch (err) {
    res.status(500).json({ error: "Server error" });
  }
});

// === PROFILE API ===
app.get("/api/user/:id", async (req: Request, res: Response) => {
  const userId = parsePositiveInt(req.params.id);

  try {
    if (!userId) return res.status(400).json({ error: "Invalid user id" });

    const result = await pool.query(
      "SELECT id, username, email FROM players WHERE id = $1",
      [userId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    return res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: "Server error" });
  }
});

// === EMAIL VERIFICATION ===
app.get("/verify-email", async (req: Request, res: Response) => {
  const { token } = req.query;
  
  if (!token || typeof token !== "string") {
    return res.status(400).json({ error: "Invalid verification token" });
  }

  try {
    const result = await pool.query(
      "UPDATE players SET email_verified = TRUE, email_verification_token = NULL WHERE email_verification_token = $1 RETURNING id, username, email",
      [token]
    );

    if (result.rowCount === 0) {
      return res.status(400).json({ error: "Invalid or expired verification token" });
    }

    const player = result.rows[0];
    console.log(`[Email Verification] ✅ Email verified for user ${player.username} (${player.email})`);
    
    // Redirect to a success page (you can create a verify-success.html)
    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Email Verified</title>
        <style>
          body { font-family: Arial, sans-serif; text-align: center; padding: 50px; background: #f5f5f5; }
          .success { color: #2e7d32; font-size: 24px; margin-bottom: 20px; }
          a { color: #0055aa; }
        </style>
      </head>
      <body>
        <div class="success">✓ Email Verified Successfully!</div>
        <p>Your email has been verified, ${player.username}.</p>
        <p><a href="/">Return to Home</a></p>
      </body>
      </html>
    `);
  } catch (err) {
    res.status(500).json({ error: "Server error" });
  }
});

// === LOGOUT ===
app.post("/api/logout", (req: Request, res: Response) => {
  req.session.destroy(() => {
    // Default cookie name for express-session
    res.clearCookie("connect.sid");
    res.json({ success: true });
  });
});

function parsePositiveInt(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) return null;
  return n;
}

// === GAMES API ===
app.get("/api/games", async (_req: Request, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT g.id, g.name, g.description, g.created_at,
              p.id AS owner_id, p.username AS owner_name
       FROM games g
       JOIN players p ON p.id = g.owner_id
       ORDER BY g.created_at DESC`
    );
    return res.json(result.rows);
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});

app.get("/api/games/:id", async (req: Request, res: Response) => {
  const gameId = parsePositiveInt(req.params.id);
  if (!gameId) return res.status(400).json({ error: "Invalid game id" });

  try {
    const result = await pool.query(
      `SELECT g.id, g.name, g.description, g.created_at, g.updated_at,
              p.id AS owner_id, p.username AS owner_name
       FROM games g
       JOIN players p ON p.id = g.owner_id
       WHERE g.id = $1`,
      [gameId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: "Game not found" });
    }

    return res.json(result.rows[0]);
  } catch {
    return res.status(500).json({ error: "Server error" });
  }
});

// === SPA ROUTES (clean URLs) ===
app.get("/player/:id", (_req: Request, res: Response) => {
  res.sendFile("player.html", { root: "public" });
});

app.get("/game/:id", (_req: Request, res: Response) => {
  res.sendFile("game.html", { root: "public" });
});

app.use((req: Request, res: Response) => {
  res.status(404).json({ error: "Not found" });
});

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  res.status(500).json({ error: "Server error" });
});

process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('[FATAL] Unhandled Rejection at:', promise, 'reason:', reason);
});

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`=================================================`);
      console.log(`🚀 Xap Master Server odpalił się na porcie ${PORT}`);
      console.log(`=================================================`);
    });
  })
  .catch((err) => {
    console.error("[DB] init failed:", err);
    process.exit(1);
  });
