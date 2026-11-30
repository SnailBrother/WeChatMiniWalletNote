/**
 * WalletNote 记账小程序后端
 * ------------------------------------------------------------
 * 1. 登录即自动注册（WalletNoteUser）
 * 2. 记账 / 统计 / 分类 / 支付方式 全部落库
 * 3. 账户保护：签名令牌 + 用户状态校验 + 数据归属校验 + 限流 + 输入校验
 * 4. 实时通知：WebSocket /ws，数据变更后推送给同一用户的所有在线端
 */
const path = require('path');

// .env 固定从脚本所在目录读取，避免用 pm2 / 其他工作目录启动时读不到
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const sql = require('mssql');
const crypto = require('crypto');
const https = require('https');
const fs = require('fs');

const app = express();
const port = 5208;

const requiredEnvVars = ['DB_USER', 'DB_PASSWORD', 'DB_SERVER', 'DB_NAME'];
const missingEnvVars = requiredEnvVars.filter(key => !process.env[key]);
if (missingEnvVars.length) {
  console.error('❌ 缺少数据库环境变量：' + missingEnvVars.join(', '));
  console.error('请在 ' + path.join(__dirname, '.env') + ' 中配置，例如：');
  console.error('DB_USER=sa');
  console.error('DB_PASSWORD=你的密码');
  console.error('DB_SERVER=127.0.0.1');
  console.error('DB_NAME=WeChatMiniProgram');
  process.exit(1);
}

// ==================== HTTPS 证书 ====================
function readCertFile(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error('❌ 无法读取 HTTPS 证书文件：' + file);
    console.error('请把证书放到该目录，或在 .env 中用 CERT_KEY_PATH / CERT_CRT_PATH 指定绝对路径');
    process.exit(1);
  }
}

const keyPath = process.env.CERT_KEY_PATH
  ? path.resolve(process.env.CERT_KEY_PATH)
  : path.join(__dirname, 'cqzypg.online.key');
const crtPath = process.env.CERT_CRT_PATH
  ? path.resolve(process.env.CERT_CRT_PATH)
  : path.join(__dirname, 'cqzypg.online_bundle.crt');

const credentials = {
  key: readCertFile(keyPath),
  cert: readCertFile(crtPath)
};

const config = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  options: { encrypt: false, trustServerCertificate: true },
  pool: { max: 20, min: 0, idleTimeoutMillis: 30000 }
};

const pool = new sql.ConnectionPool(config);
const poolConnect = pool.connect();

let dbReady = false;

poolConnect
  .then(async () => {
    console.log('Connected to SQL Server');
    await ensureSchema();
    dbReady = true;
  })
  .catch(err => {
    console.error('❌ 数据库连接失败：' + err.message);
    console.error('请检查 .env 中的 DB_USER / DB_PASSWORD / DB_SERVER / DB_NAME，');
    console.error('并确认 SQL Server 已启动、已开启 TCP 1433 端口、允许远程连接');
    process.exit(1);
  });

pool.on('error', err => {
  console.error('Database pool error:', err);
  reconnect();
});

let isReconnecting = false;
function reconnect() {
  if (isReconnecting) return;
  isReconnecting = true;
  setTimeout(async () => {
    try {
      await pool.connect();
      console.log('Database reconnected');
      isReconnecting = false;
    } catch (err) {
      console.error('Reconnection failed:', err);
      setTimeout(reconnect, 5000);
    }
  }, 3000);
}

const httpsServer = require('https').createServer(credentials, app);

// ==================== 常量 ====================
// WalletNote 小程序自己的 AppID（见 project.config.json）
// 注意：不能用小游戏的 AppID，wx.login 的 code 只能由对应 AppID 兑换
const WX_APPID = 'wx63a02a2434f3af5d';
// 必须填 wx63a02a2434f3af5d 这个小程序自己的 AppSecret
// 获取位置：小程序后台 → 开发管理 → 开发设置 → 开发者ID → AppSecret
const WX_SECRET = '69b66281cd5faac03e8f2457f153151a';
const APP_SECRET = WX_SECRET || '69b66281cd5faac03e8f2457f153151a'; // 登录令牌签名密钥

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 登录令牌 7 天

const CATEGORY_ICON_COUNT = 11;
const PAYMENT_ICON_COUNT = 9;
const CATEGORY_ICON_BASE = 'https://www.cqzypg.online/backend/images/WeChatMiniProgram/WalletNote/WalletNoteCategory/';
const PAYMENT_ICON_BASE = 'https://www.cqzypg.online/backend/images/WeChatMiniProgram/WalletNote/WalletNotePaymentMethod/';
// 用户头像：文件保存在后端目录的 images/WeChatMiniProgram/WalletNote/Avatar 下
const AVATAR_DIR = path.join(__dirname, 'images', 'WeChatMiniProgram', 'WalletNote', 'Avatar');
const AVATAR_BASE = 'https://www.cqzypg.online/backend/images/WeChatMiniProgram/WalletNote/Avatar/';

const T = {
  user: 'WeChatMiniProgram.dbo.WalletNoteUser',
  pay: 'WeChatMiniProgram.dbo.WalletNotePaymentMethod',
  cat: 'WeChatMiniProgram.dbo.WalletNoteCategory',
  list: 'WeChatMiniProgram.dbo.WalletNoteList',
  share: 'WeChatMiniProgram.dbo.WalletNoteShareRequest'
};

// 方向：1 支出  2 收入；分类与支付方式两个方向都提供，可在设置里停用不需要的
const DEFAULT_CATEGORIES = [
  ['购物', 1], ['餐饮', 2], ['红包', 3], ['工资', 4], ['娱乐', 5], ['送礼', 6],
  ['交通', 7], ['奖金', 8], ['宠物', 9], ['医疗', 10], ['其他', 11]
];
const DEFAULT_PAYMENTS = [
  ['微信', 1], ['支付宝', 2], ['抖音', 3], ['云闪付', 4], ['提货卡', 5],
  ['信用卡', 6], ['银行卡', 7], ['现金', 8], ['其他', 9]
];

// ==================== 工具 ====================
function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/** 数据库 DATE 字段转成本地 YYYY-MM-DD 字符串（mssql 返回 Date 对象） */
function formatDateValue(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.slice(0, 10);
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function dateStr(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function monthRange(year, month) {
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 0);
  return { start: dateStr(start), end: dateStr(end) };
}

function yearRange(year) {
  return { start: dateStr(new Date(year, 0, 1)), end: dateStr(new Date(year, 11, 31)) };
}

function isValidDateStr(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const d = new Date(String(value) + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return false;
  const y = d.getFullYear();
  return y >= 2000 && y <= 2100;
}

function iconUrl(base, iconId, iconCount) {
  const id = Number(iconId);
  const limit = Number(iconCount) || 1;
  const safe = id >= 1 && id <= limit ? Math.floor(id) : 1;
  return base + safe + '.png';
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    openid: row.openid,
    nickName: row.nick_name || '',
    avatarId: Number(row.avatar_id) || 1,
    avatarUrl: row.avatar_url || '',
    status: Number(row.status),
    registerTime: row.register_time
  };
}

function mapDictionary(row, base, iconCount) {
  return {
    id: row.id,
    direction: Number(row.direction),
    name: row.name,
    iconId: row.icon_id == null ? 0 : Number(row.icon_id),
    iconUrl: iconUrl(base, row.icon_id, iconCount),
    sortOrder: Number(row.sort_order) || 0,
    status: Number(row.status)
  };
}

function mapBill(row) {
  return {
    id: row.id,
    direction: Number(row.direction),
    amount: round2(row.amount),
    categoryId: row.category_id == null ? null : Number(row.category_id),
    paymentMethodId: row.payment_method_id == null ? null : Number(row.payment_method_id),
    transactionDate: formatDateValue(row.transaction_date),
    note: row.note || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/** 共享申请：附带对端用户信息，前端不用再单独查 */
function mapShareRequest(row) {
  return {
    id: row.id,
    status: Number(row.status),
    message: row.message || '',
    createdAt: row.created_at,
    handledAt: row.handled_at,
    peer: {
      id: row.peer_id == null ? null : Number(row.peer_id),
      nickName: row.peer_name || '记账用户',
      avatarUrl: row.peer_avatar || ''
    }
  };
}

/** 包裹异步路由，统一错误处理 */
function wrap(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(err => {
      console.error(`[${req.method} ${req.originalUrl}]`, err);
      if (res.headersSent) return;
      res.status(500).json({ success: false, error: '服务器内部异常' });
    });
  };
}

function toInt(value, min, max, fallback) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  if (n < min || n > max) return fallback;
  return n;
}

// ==================== 保证表结构 ====================
async function ensureSchema() {
  await pool.request().query(`
    IF OBJECT_ID('${T.user}', 'U') IS NULL
    BEGIN
      CREATE TABLE ${T.user} (
        id            INT IDENTITY(1,1) PRIMARY KEY,
        openid        VARCHAR(64)   NOT NULL,
        nick_name     NVARCHAR(32)  NULL,
        avatar_id     INT           NULL CONSTRAINT DF_User_avatar DEFAULT 1,
        register_time DATETIME2(0)  NOT NULL CONSTRAINT DF_User_reg DEFAULT (SYSDATETIME()),
        status        TINYINT       NOT NULL CONSTRAINT DF_User_status DEFAULT 1
                      CONSTRAINT CK_User_status CHECK (status IN (0,1)),
        remark        NVARCHAR(128) NULL,
        CONSTRAINT UQ_User_openid UNIQUE (openid)
      );
    END

    -- 注意：sys.columns 必须限定到目标库，否则会去“当前连接库”里查，
    -- 当 .env 的 DB_NAME 与 WeChatMiniProgram 不一致时会误判成“列不存在”
    IF COL_LENGTH('${T.user}', 'avatar_url') IS NULL
    BEGIN
      BEGIN TRY
        ALTER TABLE ${T.user} ADD avatar_url NVARCHAR(255) NULL;
      END TRY
      BEGIN CATCH
        -- 2705：列已存在（并发/元数据不可见时可能出现），直接忽略
        IF ERROR_NUMBER() <> 2705 THROW;
      END CATCH
    END
  `);

  await pool.request().query(`
    IF OBJECT_ID('${T.pay}', 'U') IS NULL
    BEGIN
      CREATE TABLE ${T.pay} (
        id         INT IDENTITY(1,1) PRIMARY KEY,
        openid     VARCHAR(64)  NOT NULL,
        direction  TINYINT      NOT NULL CHECK (direction IN (1,2)),
        name       NVARCHAR(50) NOT NULL,
        icon_id    INT          NULL,
        sort_order INT          NOT NULL DEFAULT 0,
        status     TINYINT      NOT NULL DEFAULT 1 CHECK (status IN (0,1)),
        CONSTRAINT FK_PM_User FOREIGN KEY (openid)
          REFERENCES ${T.user}(openid) ON DELETE CASCADE
      );
    END
  `);

  await pool.request().query(`
    IF OBJECT_ID('${T.cat}', 'U') IS NULL
    BEGIN
      CREATE TABLE ${T.cat} (
        id         INT IDENTITY(1,1) PRIMARY KEY,
        openid     VARCHAR(64)  NOT NULL,
        direction  TINYINT      NOT NULL CHECK (direction IN (1,2)),
        name       NVARCHAR(50) NOT NULL,
        icon_id    INT          NULL,
        sort_order INT          NOT NULL DEFAULT 0,
        status     TINYINT      NOT NULL DEFAULT 1 CHECK (status IN (0,1)),
        CONSTRAINT FK_Cat_User FOREIGN KEY (openid)
          REFERENCES ${T.user}(openid) ON DELETE CASCADE
      );
    END
  `);

  await pool.request().query(`
    IF OBJECT_ID('${T.list}', 'U') IS NULL
    BEGIN
      CREATE TABLE ${T.list} (
        id                INT IDENTITY(1,1) PRIMARY KEY,
        openid            VARCHAR(64)   NOT NULL,
        direction         TINYINT       NOT NULL CHECK (direction IN (1,2)),
        payment_method_id INT           NULL,
        category_id       INT           NULL,
        amount            DECIMAL(18,2) NOT NULL CHECK (amount > 0),
        transaction_date  DATE          NOT NULL,
        note              NVARCHAR(500) NULL,
        created_at        DATETIME2(0)  NOT NULL CONSTRAINT DF_List_created DEFAULT (SYSDATETIME()),
        updated_at        DATETIME2(0)  NOT NULL CONSTRAINT DF_List_updated DEFAULT (SYSDATETIME()),
        is_deleted        BIT           NOT NULL CONSTRAINT DF_List_del DEFAULT 0,
        CONSTRAINT FK_List_User FOREIGN KEY (openid)
          REFERENCES ${T.user}(openid) ON DELETE CASCADE
      );
    END
  `);

  // 账单共享申请：同一对（主人 + 申请人）只保留一条，重复申请走更新
  await pool.request().query(`
    IF OBJECT_ID('${T.share}', 'U') IS NULL
    BEGIN
      CREATE TABLE ${T.share} (
        id               INT IDENTITY(1,1) PRIMARY KEY,
        owner_openid     VARCHAR(64)   NOT NULL,
        requester_openid VARCHAR(64)   NOT NULL,
        status           TINYINT       NOT NULL CONSTRAINT DF_Req_status DEFAULT 0
                         CONSTRAINT CK_Req_status CHECK (status IN (0,1,2)),
        message          NVARCHAR(200) NULL,
        created_at       DATETIME2(0)  NOT NULL CONSTRAINT DF_Req_created DEFAULT (SYSDATETIME()),
        handled_at       DATETIME2(0)  NULL,
        CONSTRAINT UQ_Req_pair UNIQUE (owner_openid, requester_openid),
        CONSTRAINT FK_Req_Owner FOREIGN KEY (owner_openid)
          REFERENCES ${T.user}(openid) ON DELETE CASCADE,
        CONSTRAINT FK_Req_Requester FOREIGN KEY (requester_openid)
          REFERENCES ${T.user}(openid)
      );
    END
  `);

  // 索引可能已由 README 的建表脚本创建，这里直接创建并忽略“索引已存在”(1913)，
  // 保证重复启动不会因为索引重名而中断
  await pool.request().query(`
    BEGIN TRY
      CREATE INDEX IX_List_openid_date ON ${T.list}(openid, transaction_date DESC)
        INCLUDE (direction, amount, category_id);
    END TRY
    BEGIN CATCH
      IF ERROR_NUMBER() <> 1913 THROW;
    END CATCH

    BEGIN TRY
      CREATE INDEX IX_List_openid_cat ON ${T.list}(openid, category_id, direction);
    END TRY
    BEGIN CATCH
      IF ERROR_NUMBER() <> 1913 THROW;
    END CATCH
  `);

  console.log('Schema check ok: WalletNote tables ready');
}

// ==================== 默认字典 ====================
/** 生成支出/收入两个方向共用的 VALUES 行 */
function defaultRowsSql(rows) {
  const parts = [];
  [1, 2].forEach(direction => {
    rows.forEach(([name, iconId], index) => {
      parts.push(`(${direction}, N'${name}', ${Math.floor(iconId)}, ${index})`);
    });
  });
  return parts.join(', ');
}

/** 补齐缺失的默认字典：按“方向 + 名称”判断，已存在（含已停用）的不会重复插入 */
async function ensureDefaults(openid) {
  await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(`
      INSERT INTO ${T.cat} (openid, direction, name, icon_id, sort_order, status)
      SELECT @openid, v.direction, v.name, v.icon_id, v.sort_order, 1
      FROM (VALUES ${defaultRowsSql(DEFAULT_CATEGORIES)}) AS v(direction, name, icon_id, sort_order)
      WHERE NOT EXISTS (
        SELECT 1 FROM ${T.cat} c
        WHERE c.openid = @openid AND c.direction = v.direction AND c.name = v.name
      )
    `);

  await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(`
      INSERT INTO ${T.pay} (openid, direction, name, icon_id, sort_order, status)
      SELECT @openid, v.direction, v.name, v.icon_id, v.sort_order, 1
      FROM (VALUES ${defaultRowsSql(DEFAULT_PAYMENTS)}) AS v(direction, name, icon_id, sort_order)
      WHERE NOT EXISTS (
        SELECT 1 FROM ${T.pay} p
        WHERE p.openid = @openid AND p.direction = v.direction AND p.name = v.name
      )
    `);
}

/** 登录时确保用户存在（自动注册） */
async function ensureUser(openid) {
  const findSql = `SELECT TOP 1 id, openid, nick_name, avatar_id, avatar_url, status, register_time
                   FROM ${T.user} WHERE openid = @openid`;
  const found = await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(findSql);
  if (found.recordset[0]) return { user: found.recordset[0], isNew: false };

  let isNew = true;
  try {
    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await new sql.Request(transaction)
        .input('openid', sql.NVarChar(64), openid)
        .query(`INSERT INTO ${T.user} (openid, nick_name, avatar_id, status)
                VALUES (@openid, N'记账用户', 1, 1)`);
      await transaction.commit();
    } catch (err) {
      try { await transaction.rollback(); } catch (e) { /* ignore */ }
      throw err;
    }
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) {
      isNew = false; // 并发注册，另一请求已创建
    } else {
      throw err;
    }
  }

  const rs = await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(findSql);
  return { user: rs.recordset[0], isNew };
}

// ==================== 令牌 ====================
function signToken(openid) {
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const payload = Buffer.from(`${openid}|${expiresAt}`).toString('base64url');
  const sig = crypto.createHmac('sha256', APP_SECRET).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

function verifyToken(token) {
  if (typeof token !== 'string' || !token) return null;
  const idx = token.lastIndexOf('.');
  if (idx <= 0) return null;
  const payload = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = crypto.createHmac('sha256', APP_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  let decoded = '';
  try {
    decoded = Buffer.from(payload, 'base64url').toString('utf8');
  } catch (e) {
    return null;
  }
  const parts = decoded.split('|');
  const openid = parts[0];
  const expiresAt = Number(parts[1]);
  if (!openid || !expiresAt) return null;
  return { openid, expired: Date.now() > expiresAt };
}

// ==================== 用户状态缓存 ====================
const USER_CACHE = new Map(); // openid -> { user, expireAt }
const USER_CACHE_TTL = 60 * 1000;

async function getAuthUser(openid) {
  const now = Date.now();
  const cached = USER_CACHE.get(openid);
  if (cached && cached.expireAt > now) return cached.user;

  const rs = await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(`SELECT TOP 1 id, openid, nick_name, avatar_id, avatar_url, status, register_time
            FROM ${T.user} WHERE openid = @openid`);
  const user = rs.recordset[0] || null;
  if (user) USER_CACHE.set(openid, { user, expireAt: now + USER_CACHE_TTL });
  return user;
}

// ==================== 中间件：身份验证 ====================
const PUBLIC_PATHS = ['/login', '/health'];

function isPublicPath(path) {
  return PUBLIC_PATHS.some(p => path === p || path.startsWith(p + '/'));
}

function extractOpenId(req) {
  const header = req.headers['x-openid'] || req.headers['x-open-id'];
  if (header) return String(header).trim();
  const body = req.body || {};
  if (body.openid) return String(body.openid).trim();
  if (req.query && req.query.openid) return String(req.query.openid).trim();
  if (req.params && req.params.openid) return String(req.params.openid).trim();
  return '';
}

async function authMiddleware(req, res, next) {
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  if (isPublicPath(req.path)) return next();

  const verified = verifyToken(req.headers['x-token']);
  if (!verified) {
    return res.status(401).json({ success: false, code: 'TOKEN_INVALID', error: '登录状态无效，请重新进入小程序' });
  }
  if (verified.expired) {
    return res.status(401).json({ success: false, code: 'TOKEN_EXPIRED', error: '登录已过期，请重新进入小程序' });
  }

  const headerOpenid = extractOpenId(req);
  if (headerOpenid && headerOpenid !== verified.openid) {
    return res.status(401).json({ success: false, code: 'TOKEN_MISMATCH', error: '身份校验失败' });
  }

  try {
    const user = await getAuthUser(verified.openid);
    if (!user) {
      return res.status(403).json({ success: false, code: 'NOT_REGISTERED', error: '账号不存在，请重新登录' });
    }
    if (Number(user.status) !== 1) {
      return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', error: '账号已被停用' });
    }
    req.openId = verified.openid;
    req.user = user;
    return next();
  } catch (err) {
    return res.status(500).json({ success: false, error: '身份校验异常' });
  }
}

// ==================== 中间件：限流 ====================
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_READ = 180;     // 每分钟读请求
const RATE_MAX_WRITE = 60;     // 每分钟写请求
const RATE_MAX_LOGIN = 20;     // 每分钟每个 IP 登录次数
const rateBuckets = new Map();

function hitRate(key, max) {
  const now = Date.now();
  let arr = rateBuckets.get(key);
  if (!arr) { arr = []; rateBuckets.set(key, arr); }
  while (arr.length && now - arr[0] > RATE_WINDOW_MS) arr.shift();
  if (arr.length >= max) return false;
  arr.push(now);
  return true;
}

function rateLimitMiddleware(req, res, next) {
  if (req.method === 'OPTIONS') return next();
  const isWrite = req.method !== 'GET';
  const key = `${req.openId || req.ip || 'unknown'}:${isWrite ? 'w' : 'r'}`;
  const max = isWrite ? RATE_MAX_WRITE : RATE_MAX_READ;
  if (!hitRate(key, max)) {
    res.set('Retry-After', '60');
    return res.status(429).json({ success: false, code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试' });
  }
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [key, arr] of rateBuckets.entries()) {
    while (arr.length && now - arr[0] > RATE_WINDOW_MS) arr.shift();
    if (arr.length === 0) rateBuckets.delete(key);
  }
}, 5 * 60 * 1000);

// ==================== 全局中间件 ====================
app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  next();
});

app.get('/', (req, res) => res.send('WalletNote API is running...'));
app.get('/api/WeChatMiniProgram/health', (req, res) => res.json({ success: true, time: Date.now() }));

// 数据库未就绪时返回 503，避免启动瞬间的请求直接报错
app.use((req, res, next) => {
  if (!dbReady) {
    return res.status(503).json({ success: false, code: 'DB_NOT_READY', error: '服务正在启动，请稍后重试' });
  }
  next();
});

// ==================== 登录（自动注册） ====================
function wxCode2Session(code) {
  return new Promise((resolve, reject) => {
    const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${WX_APPID}&secret=${WX_SECRET}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
    const req = https.get(url, response => {
      let raw = '';
      response.on('data', chunk => { raw += chunk; });
      response.on('end', () => {
        try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('微信登录返回解析失败')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => { req.destroy(new Error('微信登录接口超时')); });
  });
}

app.post('/api/WeChatMiniProgram/login', wrap(async (req, res) => {
  const code = req.body && req.body.code;
  if (!code) return res.status(400).json({ success: false, error: '缺少登录 code' });
  if (!WX_SECRET) {
    return res.status(500).json({
      success: false,
      error: '服务器未配置小程序 AppSecret（AppID: wx63a02a2434f3af5d），请在代码顶部 WX_SECRET 处填写'
    });
  }
  if (!hitRate(`login:${req.ip}`, RATE_MAX_LOGIN)) {
    return res.status(429).json({ success: false, code: 'RATE_LIMITED', error: '登录过于频繁，请稍后再试' });
  }

  const wxData = await wxCode2Session(String(code));
  if (wxData.errcode) {
    console.error(`微信登录失败 errcode=${wxData.errcode} errmsg=${wxData.errmsg}`);
    return res.status(400).json({
      success: false,
      code: 'WX_LOGIN_FAILED',
      wxErrcode: wxData.errcode,
      error: `微信登录失败(${wxData.errcode})：${wxData.errmsg || '未知错误'}`
    });
  }
  const openid = wxData.openid;
  if (!openid) return res.status(400).json({ success: false, error: '获取 openid 失败' });

  // 进入即自动注册
  const { user } = await ensureUser(openid);
  if (!user) return res.status(500).json({ success: false, error: '账号初始化失败' });
  if (Number(user.status) !== 1) {
    return res.status(403).json({ success: false, code: 'ACCOUNT_DISABLED', error: '账号已被停用' });
  }
  await ensureDefaults(openid);
  USER_CACHE.delete(openid);

  const { token, expiresAt } = signToken(openid);
  const dictionaries = await loadDictionaries(openid);

  res.json({
    success: true,
    openid,
    token,
    expiresAt,
    user: mapUser(user),
    ...dictionaries
  });
}));

// ==================== 受保护接口 ====================
app.use('/api/WeChatMiniProgram', authMiddleware, rateLimitMiddleware);

async function loadDictionaries(openid) {
  const catRs = await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(`SELECT id, direction, name, icon_id, sort_order, status
            FROM ${T.cat} WHERE openid = @openid
            ORDER BY direction ASC, sort_order ASC, id ASC`);
  const payRs = await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .query(`SELECT id, direction, name, icon_id, sort_order, status
            FROM ${T.pay} WHERE openid = @openid
            ORDER BY direction ASC, sort_order ASC, id ASC`);

  return {
    categories: catRs.recordset.map(row => mapDictionary(row, CATEGORY_ICON_BASE, CATEGORY_ICON_COUNT)),
    paymentMethods: payRs.recordset.map(row => mapDictionary(row, PAYMENT_ICON_BASE, PAYMENT_ICON_COUNT)),
    iconBase: {
      category: CATEGORY_ICON_BASE,
      paymentMethod: PAYMENT_ICON_BASE,
      categoryCount: CATEGORY_ICON_COUNT,
      paymentCount: PAYMENT_ICON_COUNT
    }
  };
}

/** 启动/刷新时一次性拉取用户与字典 */
app.get('/api/WeChatMiniProgram/bootstrap', wrap(async (req, res) => {
  const user = await getAuthUser(req.openId);
  const dictionaries = await loadDictionaries(req.openId);
  res.json({ success: true, user: mapUser(user), ...dictionaries });
}));

// ==================== 账单 ====================
async function findUserById(id) {
  const rs = await pool.request()
    .input('id', sql.Int, id)
    .query(`SELECT TOP 1 id, openid, nick_name, avatar_url FROM ${T.user} WHERE id = @id`);
  return rs.recordset[0] || null;
}

/** 申请人是否已获得账单主人的查看授权 */
async function hasViewPermission(ownerOpenid, requesterOpenid) {
  const rs = await pool.request()
    .input('owner', sql.NVarChar(64), ownerOpenid)
    .input('requester', sql.NVarChar(64), requesterOpenid)
    .query(`SELECT TOP 1 id FROM ${T.share}
            WHERE owner_openid = @owner AND requester_openid = @requester AND status = 1`);
  return !!rs.recordset[0];
}

app.get('/api/WeChatMiniProgram/bills', wrap(async (req, res) => {
  const page = toInt(req.query.page, 1, 100000, 1);
  const pageSize = toInt(req.query.pageSize, 1, 2000, 50);
  const direction = req.query.direction ? Number(req.query.direction) : 0;
  const categoryId = req.query.categoryId ? Number(req.query.categoryId) : 0;
  const keyword = String(req.query.keyword || '').trim().slice(0, 50);
  const start = req.query.start && isValidDateStr(req.query.start) ? String(req.query.start) : null;
  const end = req.query.end && isValidDateStr(req.query.end) ? String(req.query.end) : null;

  // ownerId 不是自己时，按“查看他人账本”处理，必须已有通过的共享申请
  let targetOpenid = req.openId;
  let viewOther = false;
  const ownerId = toInt(req.query.ownerId, 1, Number.MAX_SAFE_INTEGER, 0);
  if (ownerId && ownerId !== Number(req.user.id)) {
    const owner = await findUserById(ownerId);
    if (!owner) return res.status(404).json({ success: false, error: '账本不存在' });
    if (!(await hasViewPermission(owner.openid, req.openId))) {
      return res.status(403).json({ success: false, code: 'NO_SHARE_PERMISSION', error: '没有查看该账本的权限' });
    }
    targetOpenid = owner.openid;
    viewOther = true;
  }

  // 查看他人账本时账单要加别名 l，JOIN 对方的分类与支付方式
  const col = name => (viewOther ? `l.${name}` : name);
  const conditions = [`${col('openid')} = @openid`, `${col('is_deleted')} = 0`];
  const request = pool.request().input('openid', sql.NVarChar(64), targetOpenid);

  if (start) {
    conditions.push(`${col('transaction_date')} >= @start`);
    request.input('start', sql.VarChar(10), start);
  }
  if (end) {
    conditions.push(`${col('transaction_date')} <= @end`);
    request.input('end', sql.VarChar(10), end);
  }
  if (direction === 1 || direction === 2) {
    conditions.push(`${col('direction')} = @direction`);
    request.input('direction', sql.TinyInt, direction);
  }
  if (categoryId > 0) {
    conditions.push(`${col('category_id')} = @categoryId`);
    request.input('categoryId', sql.Int, categoryId);
  }
  if (keyword) {
    conditions.push(`${col('note')} LIKE @keyword`);
    request.input('keyword', sql.NVarChar(60), `%${keyword}%`);
  }

  const where = conditions.join(' AND ');
  request.input('offset', sql.Int, (page - 1) * pageSize);
  request.input('pageSize', sql.Int, pageSize);

  const fromSql = viewOther
    ? `${T.list} l
       LEFT JOIN ${T.cat} c ON c.id = l.category_id AND c.openid = l.openid
       LEFT JOIN ${T.pay} p ON p.id = l.payment_method_id AND p.openid = l.openid`
    : T.list;
  // 他人账本的分类/支付方式属于主人自己，必须由服务端 JOIN 出来，
  // 不能用申请人的本地字典（ID 会撞车，名字和图标都是错的）
  const selectSql = viewOther
    ? `SELECT l.id, l.direction, l.amount, l.category_id, l.payment_method_id,
              CONVERT(VARCHAR(10), l.transaction_date, 23) AS transaction_date,
              l.note, l.created_at, l.updated_at,
              c.name AS category_name, c.icon_id AS category_icon_id,
              p.name AS payment_name, p.icon_id AS payment_icon_id
       FROM ${fromSql}`
    : `SELECT id, direction, amount, category_id, payment_method_id,
              CONVERT(VARCHAR(10), transaction_date, 23) AS transaction_date,
              note, created_at, updated_at
       FROM ${fromSql}`;

  const rs = await request.query(`
    ${selectSql}
    WHERE ${where}
    ORDER BY ${col('transaction_date')} DESC, ${col('id')} DESC
    OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY;
  `);

  const countRequest = pool.request().input('openid', sql.NVarChar(64), targetOpenid);
  if (start) countRequest.input('start', sql.VarChar(10), start);
  if (end) countRequest.input('end', sql.VarChar(10), end);
  if (direction === 1 || direction === 2) countRequest.input('direction', sql.TinyInt, direction);
  if (categoryId > 0) countRequest.input('categoryId', sql.Int, categoryId);
  if (keyword) countRequest.input('keyword', sql.NVarChar(60), `%${keyword}%`);

  const countFrom = viewOther ? `${T.list} l` : T.list;
  const countRs = await countRequest.query(`SELECT COUNT(1) AS total FROM ${countFrom} WHERE ${where}`);
  const total = Number(countRs.recordset[0].total) || 0;

  const list = rs.recordset.map(row => {
    const bill = mapBill(row);
    if (!viewOther) return bill;
    return Object.assign(bill, {
      categoryName: row.category_name || '未分类',
      categoryIconId: row.category_icon_id == null ? 0 : Number(row.category_icon_id),
      categoryIconUrl: iconUrl(CATEGORY_ICON_BASE, row.category_icon_id, CATEGORY_ICON_COUNT),
      paymentName: row.payment_name || '未指定',
      paymentIconId: row.payment_icon_id == null ? 0 : Number(row.payment_icon_id),
      paymentIconUrl: iconUrl(PAYMENT_ICON_BASE, row.payment_icon_id, PAYMENT_ICON_COUNT)
    });
  });

  res.json({
    success: true,
    list,
    total,
    page,
    pageSize,
    viewOther,
    hasMore: page * pageSize < total
  });
}));

async function getOwnedDictionary(table, openid, id) {
  if (!id) return null;
  const rs = await pool.request()
    .input('openid', sql.NVarChar(64), openid)
    .input('id', sql.Int, id)
    .query(`SELECT TOP 1 id, direction, name, icon_id, sort_order, status
            FROM ${table} WHERE id = @id AND openid = @openid`);
  return rs.recordset[0] || null;
}

function validateBillBody(body) {
  const direction = Number(body.direction);
  if (direction !== 1 && direction !== 2) return { error: '请选择支出或收入' };

  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 99999999) return { error: '金额不合法' };

  const transactionDate = String(body.transactionDate || '');
  if (!isValidDateStr(transactionDate)) return { error: '日期不合法' };

  const note = String(body.note == null ? '' : body.note).trim().slice(0, 200);

  return {
    value: {
      direction,
      amount: round2(amount),
      transactionDate,
      note,
      categoryId: toInt(body.categoryId, 1, Number.MAX_SAFE_INTEGER, 0),
      paymentMethodId: toInt(body.paymentMethodId, 1, Number.MAX_SAFE_INTEGER, 0)
    }
  };
}

async function validateBillRelations(openid, data) {
  if (!data.categoryId) return '请选择分类';
  const category = await getOwnedDictionary(T.cat, openid, data.categoryId);
  if (!category || Number(category.status) !== 1) return '分类不存在或已停用';
  if (Number(category.direction) !== data.direction) return '分类与收支方向不匹配';

  if (data.paymentMethodId) {
    const payment = await getOwnedDictionary(T.pay, openid, data.paymentMethodId);
    if (!payment || Number(payment.status) !== 1) return '支付方式不存在或已停用';
    if (Number(payment.direction) !== data.direction) return '支付方式与收支方向不匹配';
  }
  return '';
}

app.post('/api/WeChatMiniProgram/bills', wrap(async (req, res) => {
  const parsed = validateBillBody(req.body || {});
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
  const data = parsed.value;

  const relationError = await validateBillRelations(req.openId, data);
  if (relationError) return res.status(400).json({ success: false, error: relationError });

  const request = pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .input('direction', sql.TinyInt, data.direction)
    .input('amount', sql.Decimal(18, 2), data.amount)
    .input('categoryId', sql.Int, data.categoryId)
    .input('paymentMethodId', sql.Int, data.paymentMethodId || null)
    .input('transactionDate', sql.Date, data.transactionDate)
    .input('note', sql.NVarChar(500), data.note);

  const inserted = await request.query(`
    INSERT INTO ${T.list}
      (openid, direction, payment_method_id, category_id, amount, transaction_date, note)
    OUTPUT INSERTED.id
    VALUES (@openid, @direction, @paymentMethodId, @categoryId, @amount, @transactionDate, @note);
  `);

  const id = inserted.recordset[0].id;
  const row = await pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .input('id', sql.Int, id)
    .query(`SELECT id, direction, amount, category_id, payment_method_id,
                   CONVERT(VARCHAR(10), transaction_date, 23) AS transaction_date,
                   note, created_at, updated_at
            FROM ${T.list} WHERE id = @id AND openid = @openid`);

  notifyUser(req.openId, 'bill', 'create');
  res.json({ success: true, bill: mapBill(row.recordset[0]) });
}));

app.put('/api/WeChatMiniProgram/bills/:id', wrap(async (req, res) => {
  const id = toInt(req.params.id, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!id) return res.status(400).json({ success: false, error: '账单 ID 不合法' });

  const exists = await pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .input('id', sql.Int, id)
    .query(`SELECT TOP 1 id FROM ${T.list} WHERE id = @id AND openid = @openid AND is_deleted = 0`);
  if (!exists.recordset[0]) return res.status(404).json({ success: false, error: '账单不存在' });

  const parsed = validateBillBody(req.body || {});
  if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
  const data = parsed.value;

  const relationError = await validateBillRelations(req.openId, data);
  if (relationError) return res.status(400).json({ success: false, error: relationError });

  await pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .input('id', sql.Int, id)
    .input('direction', sql.TinyInt, data.direction)
    .input('amount', sql.Decimal(18, 2), data.amount)
    .input('categoryId', sql.Int, data.categoryId)
    .input('paymentMethodId', sql.Int, data.paymentMethodId || null)
    .input('transactionDate', sql.Date, data.transactionDate)
    .input('note', sql.NVarChar(500), data.note)
    .query(`UPDATE ${T.list}
            SET direction = @direction, amount = @amount, category_id = @categoryId,
                payment_method_id = @paymentMethodId, transaction_date = @transactionDate,
                note = @note, updated_at = SYSDATETIME()
            WHERE id = @id AND openid = @openid AND is_deleted = 0`);

  notifyUser(req.openId, 'bill', 'update');
  res.json({ success: true });
}));

app.delete('/api/WeChatMiniProgram/bills/:id', wrap(async (req, res) => {
  const id = toInt(req.params.id, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!id) return res.status(400).json({ success: false, error: '账单 ID 不合法' });

  const result = await pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .input('id', sql.Int, id)
    .query(`UPDATE ${T.list}
            SET is_deleted = 1, updated_at = SYSDATETIME()
            WHERE id = @id AND openid = @openid AND is_deleted = 0`);

  if (!result.rowsAffected[0]) return res.status(404).json({ success: false, error: '账单不存在' });

  notifyUser(req.openId, 'bill', 'delete');
  res.json({ success: true });
}));

// ==================== 统计 ====================
app.get('/api/WeChatMiniProgram/statistics', wrap(async (req, res) => {
  const now = new Date();
  const year = toInt(req.query.year, 2000, 2100, now.getFullYear());
  const month = toInt(req.query.month, 1, 12, now.getMonth() + 1);
  const { start, end } = monthRange(year, month);
  const yearDates = yearRange(year);

  const trendStartDate = new Date(year, month - 1 - 5, 1);
  const trendStart = dateStr(trendStartDate);

  const statRequest = () => pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .input('start', sql.VarChar(10), start)
    .input('end', sql.VarChar(10), end)
    .input('yearStart', sql.VarChar(10), yearDates.start)
    .input('yearEnd', sql.VarChar(10), yearDates.end)
    .input('trendStart', sql.VarChar(10), trendStart);

  const [summaryRs, dailyRs, monthsRs, catRs, payRs, yearRs] = await Promise.all([
    statRequest().query(`SELECT direction, SUM(amount) AS total, COUNT(1) AS cnt
                   FROM ${T.list}
                   WHERE openid = @openid AND is_deleted = 0
                     AND transaction_date >= @start AND transaction_date <= @end
                   GROUP BY direction`),
    statRequest().query(`SELECT CONVERT(VARCHAR(10), transaction_date, 23) AS d, direction, SUM(amount) AS total
                   FROM ${T.list}
                   WHERE openid = @openid AND is_deleted = 0
                     AND transaction_date >= @start AND transaction_date <= @end
                   GROUP BY CONVERT(VARCHAR(10), transaction_date, 23), direction
                   ORDER BY d ASC`),
    statRequest().query(`SELECT YEAR(transaction_date) AS y, MONTH(transaction_date) AS m,
                          direction, SUM(amount) AS total
                   FROM ${T.list}
                   WHERE openid = @openid AND is_deleted = 0
                     AND transaction_date >= @trendStart AND transaction_date <= @end
                   GROUP BY YEAR(transaction_date), MONTH(transaction_date), direction`),
    statRequest().query(`SELECT l.direction, l.category_id, c.name AS category_name, c.icon_id,
                          SUM(l.amount) AS total
                   FROM ${T.list} l
                   LEFT JOIN ${T.cat} c ON c.id = l.category_id AND c.openid = l.openid
                   WHERE l.openid = @openid AND l.is_deleted = 0
                     AND l.transaction_date >= @start AND l.transaction_date <= @end
                   GROUP BY l.direction, l.category_id, c.name, c.icon_id`),
    statRequest().query(`SELECT l.direction, l.payment_method_id, p.name AS payment_name, p.icon_id,
                          SUM(l.amount) AS total
                   FROM ${T.list} l
                   LEFT JOIN ${T.pay} p ON p.id = l.payment_method_id AND p.openid = l.openid
                   WHERE l.openid = @openid AND l.is_deleted = 0
                     AND l.transaction_date >= @start AND l.transaction_date <= @end
                   GROUP BY l.direction, l.payment_method_id, p.name, p.icon_id`),
    statRequest().query(`SELECT MONTH(transaction_date) AS m, direction, SUM(amount) AS total
                   FROM ${T.list}
                   WHERE openid = @openid AND is_deleted = 0
                     AND transaction_date >= @yearStart AND transaction_date <= @yearEnd
                   GROUP BY MONTH(transaction_date), direction`)
  ]);

  const summary = { income: 0, expense: 0, incomeCount: 0, expenseCount: 0 };
  summaryRs.recordset.forEach(row => {
    if (Number(row.direction) === 2) {
      summary.income = round2(row.total);
      summary.incomeCount = Number(row.cnt) || 0;
    } else {
      summary.expense = round2(row.total);
      summary.expenseCount = Number(row.cnt) || 0;
    }
  });

  const daysInMonth = new Date(year, month, 0).getDate();
  const daily = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const key = `${year}-${pad2(month)}-${pad2(day)}`;
    daily.push({ date: key, income: 0, expense: 0 });
  }
  dailyRs.recordset.forEach(row => {
    const item = daily.find(d => d.date === row.d);
    if (!item) return;
    if (Number(row.direction) === 2) item.income = round2(row.total);
    else item.expense = round2(row.total);
  });

  const months6 = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(year, month - 1 - i, 1);
    months6.push({ year: d.getFullYear(), month: d.getMonth() + 1, income: 0, expense: 0 });
  }
  monthsRs.recordset.forEach(row => {
    const item = months6.find(m => m.year === Number(row.y) && m.month === Number(row.m));
    if (!item) return;
    if (Number(row.direction) === 2) item.income = round2(row.total);
    else item.expense = round2(row.total);
  });

  const yearMonths = [];
  for (let m = 1; m <= 12; m++) yearMonths.push({ month: m, income: 0, expense: 0 });
  yearRs.recordset.forEach(row => {
    const item = yearMonths[Number(row.m) - 1];
    if (!item) return;
    if (Number(row.direction) === 2) item.income = round2(row.total);
    else item.expense = round2(row.total);
  });

  const categories = catRs.recordset.map(row => ({
    direction: Number(row.direction),
    categoryId: row.category_id == null ? null : Number(row.category_id),
    name: row.category_name || '未知分类',
    iconId: row.icon_id == null ? 0 : Number(row.icon_id),
    iconUrl: iconUrl(CATEGORY_ICON_BASE, row.icon_id, CATEGORY_ICON_COUNT),
    amount: round2(row.total)
  })).sort((a, b) => b.amount - a.amount);

  const payments = payRs.recordset.map(row => ({
    direction: Number(row.direction),
    paymentMethodId: row.payment_method_id == null ? null : Number(row.payment_method_id),
    name: row.payment_name || '未指定方式',
    iconId: row.icon_id == null ? 0 : Number(row.icon_id),
    iconUrl: iconUrl(PAYMENT_ICON_BASE, row.icon_id, PAYMENT_ICON_COUNT),
    amount: round2(row.total)
  })).sort((a, b) => b.amount - a.amount);

  res.json({
    success: true,
    year,
    month,
    summary: { ...summary, balance: round2(summary.income - summary.expense) },
    daily,
    months6,
    yearMonths,
    categories,
    payments
  });
}));

// ==================== 总览 ====================
app.get('/api/WeChatMiniProgram/overview', wrap(async (req, res) => {
  const [sumRs, dayRs] = await Promise.all([
    pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .query(`SELECT direction, SUM(amount) AS total, COUNT(1) AS cnt
              FROM ${T.list}
              WHERE openid = @openid AND is_deleted = 0
              GROUP BY direction`),
    pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .query(`SELECT COUNT(DISTINCT transaction_date) AS days,
                     MIN(transaction_date) AS first_day
              FROM ${T.list}
              WHERE openid = @openid AND is_deleted = 0`)
  ]);

  const overview = { income: 0, expense: 0, count: 0, days: 0, firstDay: null };
  sumRs.recordset.forEach(row => {
    if (Number(row.direction) === 2) overview.income = round2(row.total);
    else overview.expense = round2(row.total);
    overview.count += Number(row.cnt) || 0;
  });
  if (dayRs.recordset[0]) {
    overview.days = Number(dayRs.recordset[0].days) || 0;
    overview.firstDay = dayRs.recordset[0].first_day || null;
  }

  res.json({ success: true, overview });
}));

// ==================== 分类 / 支付方式 ====================
function registerDictionaryRoutes(path, table, iconBase, iconCount) {
  app.get(`/api/WeChatMiniProgram/${path}`, wrap(async (req, res) => {
    const rs = await pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .query(`SELECT id, direction, name, icon_id, sort_order, status
              FROM ${table} WHERE openid = @openid
              ORDER BY direction ASC, sort_order ASC, id ASC`);
    res.json({ success: true, list: rs.recordset.map(row => mapDictionary(row, iconBase, iconCount)) });
  }));

  app.post(`/api/WeChatMiniProgram/${path}`, wrap(async (req, res) => {
    const body = req.body || {};
    const direction = Number(body.direction);
    if (direction !== 1 && direction !== 2) {
      return res.status(400).json({ success: false, error: '请选择支出或收入' });
    }
    const name = String(body.name || '').trim().slice(0, 20);
    if (!name) return res.status(400).json({ success: false, error: '名称不能为空' });

    const iconId = toInt(body.iconId, 1, iconCount, 1);

    const orderRs = await pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .input('direction', sql.TinyInt, direction)
      .query(`SELECT ISNULL(MAX(sort_order), 0) + 1 AS nextOrder
              FROM ${table} WHERE openid = @openid AND direction = @direction`);
    let sortOrder = toInt(body.sortOrder, 0, 100000, Number(orderRs.recordset[0].nextOrder) || 0);

    const inserted = await pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .input('direction', sql.TinyInt, direction)
      .input('name', sql.NVarChar(50), name)
      .input('iconId', sql.Int, iconId)
      .input('sortOrder', sql.Int, sortOrder)
      .query(`INSERT INTO ${table} (openid, direction, name, icon_id, sort_order, status)
              OUTPUT INSERTED.*
              VALUES (@openid, @direction, @name, @iconId, @sortOrder, 1)`);

    notifyUser(req.openId, 'dict', 'create');
    res.json({ success: true, item: mapDictionary(inserted.recordset[0], iconBase, iconCount) });
  }));

  app.put(`/api/WeChatMiniProgram/${path}/:id`, wrap(async (req, res) => {
    const id = toInt(req.params.id, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!id) return res.status(400).json({ success: false, error: 'ID 不合法' });

    const current = await getOwnedDictionary(table, req.openId, id);
    if (!current) return res.status(404).json({ success: false, error: '数据不存在' });

    const body = req.body || {};
    const name = String(body.name == null ? current.name : body.name).trim().slice(0, 20);
    if (!name) return res.status(400).json({ success: false, error: '名称不能为空' });
    const iconId = toInt(body.iconId, 1, iconCount, Number(current.icon_id) || 1);
    const sortOrder = toInt(body.sortOrder, 0, 100000, Number(current.sort_order) || 0);
    const status = body.status == null ? Number(current.status) : (Number(body.status) === 0 ? 0 : 1);

    const updated = await pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .input('id', sql.Int, id)
      .input('name', sql.NVarChar(50), name)
      .input('iconId', sql.Int, iconId)
      .input('sortOrder', sql.Int, sortOrder)
      .input('status', sql.TinyInt, status)
      .query(`UPDATE ${table}
              SET name = @name, icon_id = @iconId, sort_order = @sortOrder, status = @status
              OUTPUT INSERTED.*
              WHERE id = @id AND openid = @openid`);

    notifyUser(req.openId, 'dict', 'update');
    res.json({ success: true, item: mapDictionary(updated.recordset[0], iconBase, iconCount) });
  }));

  app.delete(`/api/WeChatMiniProgram/${path}/:id`, wrap(async (req, res) => {
    const id = toInt(req.params.id, 1, Number.MAX_SAFE_INTEGER, 0);
    if (!id) return res.status(400).json({ success: false, error: 'ID 不合法' });

    const result = await pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .input('id', sql.Int, id)
      .query(`UPDATE ${table} SET status = 0 WHERE id = @id AND openid = @openid`);

    if (!result.rowsAffected[0]) return res.status(404).json({ success: false, error: '数据不存在' });

    notifyUser(req.openId, 'dict', 'delete');
    res.json({ success: true });
  }));
}

registerDictionaryRoutes('categories', T.cat, CATEGORY_ICON_BASE, CATEGORY_ICON_COUNT);
registerDictionaryRoutes('payment-methods', T.pay, PAYMENT_ICON_BASE, PAYMENT_ICON_COUNT);

// ==================== 账单共享 ====================
const SHARE_STATUS = { pending: 0, approved: 1, rejected: 2 };

/** 我的账本号 + 收到的申请 + 发出的申请 + 已授权的账本 */
app.get('/api/WeChatMiniProgram/share/info', wrap(async (req, res) => {
  const [inRs, outRs] = await Promise.all([
    pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .query(`SELECT r.id, r.status, r.message, r.created_at, r.handled_at,
                     u.id AS peer_id, u.nick_name AS peer_name, u.avatar_url AS peer_avatar
              FROM ${T.share} r
              LEFT JOIN ${T.user} u ON u.openid = r.requester_openid
              WHERE r.owner_openid = @openid
              ORDER BY r.id DESC`),
    pool.request()
      .input('openid', sql.NVarChar(64), req.openId)
      .query(`SELECT r.id, r.status, r.message, r.created_at, r.handled_at,
                     u.id AS peer_id, u.nick_name AS peer_name, u.avatar_url AS peer_avatar
              FROM ${T.share} r
              LEFT JOIN ${T.user} u ON u.openid = r.owner_openid
              WHERE r.requester_openid = @openid
              ORDER BY r.id DESC`)
  ]);

  const outgoing = outRs.recordset.map(mapShareRequest);
  res.json({
    success: true,
    code: Number(req.user.id),
    incoming: inRs.recordset.map(mapShareRequest),
    outgoing,
    // 已通过、可在明细页切换查看的账本
    owners: outgoing.filter(item => item.status === SHARE_STATUS.approved)
      .map(item => ({ id: item.peer.id, nickName: item.peer.nickName, avatarUrl: item.peer.avatarUrl }))
  });
}));

/** 明细页账本切换需要的授权列表 */
app.get('/api/WeChatMiniProgram/share/owners', wrap(async (req, res) => {
  const rs = await pool.request()
    .input('openid', sql.NVarChar(64), req.openId)
    .query(`SELECT u.id, u.nick_name, u.avatar_url
            FROM ${T.share} r
            JOIN ${T.user} u ON u.openid = r.owner_openid
            WHERE r.requester_openid = @openid AND r.status = 1
            ORDER BY r.handled_at DESC, r.id DESC`);
  res.json({
    success: true,
    owners: rs.recordset.map(row => ({
      id: Number(row.id),
      nickName: row.nick_name || '记账用户',
      avatarUrl: row.avatar_url || ''
    }))
  });
}));

/** 发起申请：同一对重复申请时，已拒绝的重新置为待审批 */
app.post('/api/WeChatMiniProgram/share/requests', wrap(async (req, res) => {
  const body = req.body || {};
  const ownerCode = toInt(body.ownerCode, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!ownerCode) return res.status(400).json({ success: false, error: '请输入正确的账本号' });
  if (ownerCode === Number(req.user.id)) {
    return res.status(400).json({ success: false, error: '不能申请查看自己的账本' });
  }

  const owner = await findUserById(ownerCode);
  if (!owner) return res.status(404).json({ success: false, error: '账本号不存在' });

  const message = String(body.message == null ? '' : body.message).trim().slice(0, 200);
  const existing = await pool.request()
    .input('owner', sql.NVarChar(64), owner.openid)
    .input('requester', sql.NVarChar(64), req.openId)
    .query(`SELECT TOP 1 id, status FROM ${T.share}
            WHERE owner_openid = @owner AND requester_openid = @requester`);
  const current = existing.recordset[0];

  if (current) {
    const status = Number(current.status);
    if (status === SHARE_STATUS.approved) {
      return res.status(400).json({ success: false, error: '对方已同意，无需重复申请' });
    }
    if (status === SHARE_STATUS.pending) {
      return res.status(400).json({ success: false, error: '申请已提交，请等待对方处理' });
    }
    await pool.request()
      .input('id', sql.Int, current.id)
      .input('message', sql.NVarChar(200), message)
      .query(`UPDATE ${T.share}
              SET status = 0, message = @message, created_at = SYSDATETIME(), handled_at = NULL
              WHERE id = @id`);
  } else {
    await pool.request()
      .input('owner', sql.NVarChar(64), owner.openid)
      .input('requester', sql.NVarChar(64), req.openId)
      .input('message', sql.NVarChar(200), message)
      .query(`INSERT INTO ${T.share} (owner_openid, requester_openid, status, message)
              VALUES (@owner, @requester, 0, @message)`);
  }

  notifyUser(owner.openid, 'share', 'request');
  res.json({ success: true });
}));

/** 账单主人同意 / 拒绝申请 */
async function handleShareRequest(req, res, approve) {
  const id = toInt(req.params.id, 1, Number.MAX_SAFE_INTEGER, 0);
  if (!id) return res.status(400).json({ success: false, error: '申请 ID 不合法' });

  const rs = await pool.request()
    .input('id', sql.Int, id)
    .input('openid', sql.NVarChar(64), req.openId)
    .query(`SELECT TOP 1 id, requester_openid, status FROM ${T.share}
            WHERE id = @id AND owner_openid = @openid`);
  const request = rs.recordset[0];
  if (!request) return res.status(404).json({ success: false, error: '申请不存在' });
  if (Number(request.status) !== SHARE_STATUS.pending) {
    return res.status(400).json({ success: false, error: '该申请已处理过' });
  }

  await pool.request()
    .input('id', sql.Int, id)
    .input('openid', sql.NVarChar(64), req.openId)
    .input('status', sql.TinyInt, approve ? SHARE_STATUS.approved : SHARE_STATUS.rejected)
    .query(`UPDATE ${T.share} SET status = @status, handled_at = SYSDATETIME()
            WHERE id = @id AND owner_openid = @openid`);

  notifyUser(request.requester_openid, 'share', approve ? 'approve' : 'reject');
  res.json({ success: true });
}

app.post('/api/WeChatMiniProgram/share/requests/:id/approve', wrap((req, res) => handleShareRequest(req, res, true)));
app.post('/api/WeChatMiniProgram/share/requests/:id/reject', wrap((req, res) => handleShareRequest(req, res, false)));

// ==================== 头像上传 ====================
app.post('/api/WeChatMiniProgram/avatar', async (req, res) => {
  try {
    const openid = req.openId;
    const raw = String((req.body && req.body.data) || '');
    const base64 = raw.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    if (!base64) {
      return res.status(400).json({ success: false, error: '缺少头像数据' });
    }

    const buffer = Buffer.from(base64, 'base64');
    if (!buffer.length) {
      return res.status(400).json({ success: false, error: '头像数据无效' });
    }
    if (buffer.length > 2 * 1024 * 1024) {
      return res.status(413).json({ success: false, error: '头像不能超过 2MB' });
    }

    let ext = String((req.body && req.body.ext) || 'jpg').toLowerCase();
    if (['jpg', 'jpeg', 'png'].indexOf(ext) === -1) ext = 'jpg';

    fs.mkdirSync(AVATAR_DIR, { recursive: true });
    const fileName = Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    fs.writeFileSync(path.join(AVATAR_DIR, fileName), buffer);
    const avatarUrl = AVATAR_BASE + fileName;

    const oldRs = await pool.request()
      .input('openid', sql.NVarChar(64), openid)
      .query(`SELECT avatar_url FROM ${T.user} WHERE openid = @openid`);
    const oldUrl = oldRs.recordset[0] && oldRs.recordset[0].avatar_url;

    await pool.request()
      .input('openid', sql.NVarChar(64), openid)
      .input('avatarUrl', sql.NVarChar(255), avatarUrl)
      .query(`UPDATE ${T.user} SET avatar_url = @avatarUrl WHERE openid = @openid`);
    USER_CACHE.delete(openid);

    // 删除旧头像文件（只处理头像目录下的文件）
    if (oldUrl && oldUrl.indexOf(AVATAR_BASE) === 0) {
      try { fs.unlinkSync(path.join(AVATAR_DIR, path.basename(oldUrl))); } catch (e) { /* ignore */ }
    }

    res.json({ success: true, avatarUrl });
  } catch (err) {
    console.error('头像保存失败:', err);
    res.status(500).json({ success: false, error: '头像保存失败' });
  }
});

// ==================== WebSocket 实时通知 ====================
const wsClients = new Map(); // openid -> Set<ws>

function notifyUser(openid, scope, action) {
  const set = wsClients.get(openid);
  if (!set || set.size === 0) return;
  const payload = JSON.stringify({
    type: 'wallet:changed',
    data: { scope, action, at: Date.now() }
  });
  set.forEach(ws => {
    try { ws.send(payload); } catch (e) { /* ignore */ }
  });
}

function setupWebSocket(server) {
  let wsPkg = null;
  try {
    wsPkg = require('ws');
  } catch (e) {
    console.warn('⚠ 未安装 ws 模块，实时通知将降级为页面切换时同步');
    return;
  }

  const WebSocketServer = wsPkg.WebSocketServer || wsPkg.Server;
  if (!WebSocketServer) {
    console.warn('⚠ 当前 ws 版本不支持 WebSocketServer，实时通知已停用');
    return;
  }

  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', ws => {
    ws._openid = '';
    ws.isAlive = true;

    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', raw => {
      let msg = null;
      try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
      if (!msg || !msg.type) return;

      if (msg.type === 'wallet:join') {
        const data = msg.data || {};
        const verified = verifyToken(data.token);
        if (!verified || verified.expired) {
          try { ws.send(JSON.stringify({ type: 'wallet:auth-failed' })); } catch (e) { /* ignore */ }
          return;
        }
        if (data.openid && data.openid !== verified.openid) return;

        ws._openid = verified.openid;
        if (!wsClients.has(verified.openid)) wsClients.set(verified.openid, new Set());
        wsClients.get(verified.openid).add(ws);
        try { ws.send(JSON.stringify({ type: 'wallet:joined' })); } catch (e) { /* ignore */ }
        return;
      }

      if (msg.type === 'ping') {
        try { ws.send(JSON.stringify({ type: 'pong' })); } catch (e) { /* ignore */ }
      }
    });

    ws.on('close', () => {
      if (!ws._openid) return;
      const set = wsClients.get(ws._openid);
      if (!set) return;
      set.delete(ws);
      if (set.size === 0) wsClients.delete(ws._openid);
    });

    ws.on('error', () => { /* ignore */ });
  });

  // 心跳，清理僵死连接
  const heartbeat = setInterval(() => {
    wss.clients.forEach(ws => {
      if (ws.isAlive === false) {
        try { ws.terminate(); } catch (e) { /* ignore */ }
        return;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch (e) { /* ignore */ }
    });
  }, 30000);

  wss.on('close', () => clearInterval(heartbeat));

  console.log('WebSocket ready: /ws');
}

setupWebSocket(httpsServer);

// ==================== 404 / 错误处理 ====================
app.use((req, res) => {
  res.status(404).json({ success: false, error: '接口不存在' });
});

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ success: false, error: '服务器内部异常' });
});

httpsServer.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`❌ 端口 ${port} 已被占用，请先关闭占用进程，或在 .env 中改 PORT`);
  } else {
    console.error('❌ HTTPS 服务启动失败：' + err.message);
  }
  process.exit(1);
});

httpsServer.listen(port, () => {
  console.log(`WalletNote server is running on https://localhost:${port}`);
  if (!WX_SECRET) {
    console.warn('⚠ 未配置小程序 AppSecret，登录接口将不可用；请在 .env 中设置 WX_SECRET=你的AppSecret');
  }
});
