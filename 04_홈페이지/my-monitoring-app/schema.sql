PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('master', 'user')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'rejected', 'blocked')),
  fun_level INTEGER NOT NULL DEFAULT 1,
  points INTEGER NOT NULL DEFAULT 0,
  active_days_count INTEGER NOT NULL DEFAULT 0,
  last_checkin_date TEXT NOT NULL DEFAULT '',
  referral_code TEXT NOT NULL DEFAULT '',
  invited_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  referral_rewarded_at TEXT,
  signup_memo TEXT NOT NULL DEFAULT '',
  agreed_at TEXT NOT NULL,
  admin_note TEXT NOT NULL DEFAULT '',
  upload_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  notification_config_enc TEXT NOT NULL DEFAULT '',
  notification_config_changed_at TEXT,
  theme_preference TEXT NOT NULL DEFAULT 'dark',
  email TEXT NOT NULL DEFAULT '',
  email_marketing_agreed INTEGER NOT NULL DEFAULT 0,
  quiz_question TEXT NOT NULL DEFAULT '',
  quiz_answer_hash TEXT NOT NULL DEFAULT '',
  terms_agreed_at TEXT,
  privacy_agreed_at TEXT,
  signup_ip TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  last_ip_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON users(referral_code) WHERE referral_code != '';
CREATE INDEX IF NOT EXISTS idx_users_invited_by ON users(invited_by_user_id);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_signup_ip ON users(signup_ip);
CREATE INDEX IF NOT EXISTS idx_users_last_ip ON users(last_ip);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_type TEXT NOT NULL CHECK (board_type IN ('notice', 'free')),
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_posts_board_created ON posts(board_type, pinned DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_expires ON posts(board_type, expires_at);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, id ASC);

CREATE TABLE IF NOT EXISTS post_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(post_id)
);

CREATE INDEX IF NOT EXISTS idx_attachments_post ON post_attachments(post_id);


-- Canonical account/server/character identity registry. Legacy records remain untouched.
CREATE TABLE IF NOT EXISTS character_identity_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_uid TEXT NOT NULL,
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  character_id TEXT NOT NULL DEFAULT '',
  character_name TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(user_id, character_uid)
);
CREATE INDEX IF NOT EXISTS idx_character_identity_account
  ON character_identity_registry(user_id, account_label, server_name, character_name);

CREATE TABLE IF NOT EXISTS character_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '계정1',
  is_main INTEGER NOT NULL DEFAULT 0,
  server_name TEXT NOT NULL DEFAULT '',
  level INTEGER,
  exp_total INTEGER,
  exp_percent REAL,
  inven_adena INTEGER,
  warehouse_adena INTEGER,
  total_adena INTEGER,
  hunt_location TEXT NOT NULL DEFAULT '',
  exp_per_hour REAL,
  percent_per_hour REAL,
  today_exp_percent REAL,
  today_exp_gain INTEGER,
  today_exp_base INTEGER,
  today_exp_date TEXT NOT NULL DEFAULT '',
  today_adena_gain INTEGER,
  monitor_state TEXT NOT NULL DEFAULT 'normal',
  min_hp_pct REAL,
  pet_min_hp_pct REAL,
  highlight_items TEXT NOT NULL DEFAULT '',
  summary_memo TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, account_label, server_name, character_name)
);

CREATE INDEX IF NOT EXISTS idx_records_user ON character_records(user_id, is_main DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS daily_summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  summary_date TEXT NOT NULL,
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  end_level INTEGER,
  exp_gain_percent REAL,
  adena_gain INTEGER,
  inven_adena INTEGER,
  warehouse_adena INTEGER,
  hunt_minutes INTEGER,
  alarm_count INTEGER NOT NULL DEFAULT 0,
  disconnect_count INTEGER NOT NULL DEFAULT 0,
  highlights TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, account_label, server_name, character_name, summary_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_user_date ON daily_summaries(user_id, summary_date DESC);

CREATE TABLE IF NOT EXISTS hunt_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  hunt_location TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL DEFAULT '',
  duration_minutes INTEGER NOT NULL DEFAULT 0,
  exp_gain_percent REAL,
  exp_per_hour REAL,
  percent_per_hour REAL,
  adena_gain INTEGER,
  min_hp_pct REAL,
  pet_min_hp_pct REAL,
  alarm_count INTEGER NOT NULL DEFAULT 0,
  had_disconnect INTEGER NOT NULL DEFAULT 0,
  risk_level TEXT NOT NULL DEFAULT 'safe',
  note TEXT NOT NULL DEFAULT '',
  location_edited INTEGER NOT NULL DEFAULT 0,
  original_location TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(user_id, account_label, server_name, character_name, started_at)
);

CREATE INDEX IF NOT EXISTS idx_sessions_hunt_user ON hunt_sessions(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 캐릭터 확장 정보 (하루 1회 수집)
ALTER TABLE character_records ADD COLUMN character_class TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN character_created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN stat_str INTEGER;
ALTER TABLE character_records ADD COLUMN stat_dex INTEGER;
ALTER TABLE character_records ADD COLUMN stat_int INTEGER;
ALTER TABLE character_records ADD COLUMN stat_con INTEGER;
ALTER TABLE character_records ADD COLUMN stat_wis INTEGER;
ALTER TABLE character_records ADD COLUMN stat_cha INTEGER;
ALTER TABLE character_records ADD COLUMN ac INTEGER;
ALTER TABLE character_records ADD COLUMN mr INTEGER;
ALTER TABLE character_records ADD COLUMN max_hp INTEGER;
ALTER TABLE character_records ADD COLUMN max_mp INTEGER;
ALTER TABLE character_records ADD COLUMN pk_count INTEGER;
ALTER TABLE character_records ADD COLUMN lawful INTEGER;
ALTER TABLE character_records ADD COLUMN weight INTEGER;

-- 지갑전사 랭킹 (착용 장비 강화수치 합)
ALTER TABLE character_records ADD COLUMN equip_enhance_sum INTEGER NOT NULL DEFAULT 0;

-- 장비 타임라인 (JSON 스냅샷)
ALTER TABLE character_records ADD COLUMN equip_snapshot TEXT NOT NULL DEFAULT '';

-- OCR 사냥터 (LinMonitor 전용, 지금은 빈칸)
ALTER TABLE character_records ADD COLUMN hunt_location_ocr TEXT NOT NULL DEFAULT '';

-- 축복/강화 이벤트
CREATE TABLE IF NOT EXISTS enchant_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '',
  server_name TEXT NOT NULL DEFAULT '',
  item_name TEXT NOT NULL,
  scroll_name TEXT NOT NULL DEFAULT '',
  before_level INTEGER,
  after_level INTEGER,
  result TEXT NOT NULL DEFAULT 'unknown',
  detected_at TEXT NOT NULL,
  UNIQUE(user_id, account_label, server_name, character_name, item_name, detected_at)
);
CREATE INDEX IF NOT EXISTS idx_enchant_user_time ON enchant_events(user_id, detected_at DESC);

-- 일일 목표 (3시간 사냥 +1P)
CREATE TABLE IF NOT EXISTS daily_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_date TEXT NOT NULL,
  character_name TEXT NOT NULL DEFAULT '',
  goal_code TEXT NOT NULL,
  achieved INTEGER NOT NULL DEFAULT 0,
  points_awarded INTEGER NOT NULL DEFAULT 0,
  achieved_at TEXT,
  UNIQUE(user_id, character_name, goal_date, goal_code)
);

-- 배지 자리 (Phase 3용, 지금은 테이블만)
CREATE TABLE IF NOT EXISTS badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_code TEXT NOT NULL,
  badge_name TEXT NOT NULL DEFAULT '',
  awarded_at TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '',
  UNIQUE(user_id, badge_code)
);

-- 황금고블린 자리 (Phase 3용, 지금은 테이블만)
CREATE TABLE IF NOT EXISTS golden_goblin_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  score INTEGER NOT NULL DEFAULT 0,
  details_json TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, character_name)
);

-- 홈페이지 subtitle 커스텀 (인챈트 결과 표시용)
INSERT INTO meta(key, value) VALUES('subtitle_custom', '')
  ON CONFLICT(key) DO NOTHING;

-- 시간대별 경험치/아데나 히트맵 (Phase 2)
CREATE TABLE IF NOT EXISTS progress_heatmap (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  hour_bucket TEXT NOT NULL,
  weekday INTEGER NOT NULL DEFAULT 0,
  hour INTEGER NOT NULL DEFAULT 0,
  exp_delta REAL NOT NULL DEFAULT 0,
  adena_delta INTEGER NOT NULL DEFAULT 0,
  sample_count INTEGER NOT NULL DEFAULT 1,
  UNIQUE(user_id, character_name, hour_bucket)
);
CREATE INDEX IF NOT EXISTS idx_heatmap_user_bucket ON progress_heatmap(user_id, hour_bucket);

-- 장비 스냅샷 타임라인 이력 (Phase 2)
CREATE TABLE IF NOT EXISTS equip_snapshots_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL DEFAULT '[]',
  enhance_sum INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_equip_hist_user_char ON equip_snapshots_history(user_id, account_label, server_name, character_name, captured_at DESC);

-- Stage 3 & 확장 시각화 컬럼 (character_records)
ALTER TABLE character_records ADD COLUMN character_id TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN character_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN guild_name TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN gender_name TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN current_location TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN is_online INTEGER;
ALTER TABLE character_records ADD COLUMN login_time TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN logout_time TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN now_hp INTEGER;
ALTER TABLE character_records ADD COLUMN now_mp INTEGER;
ALTER TABLE character_records ADD COLUMN align TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN align_point INTEGER;
ALTER TABLE character_records ADD COLUMN inventory_snapshot TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN warehouse_snapshot TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN item_changes_json TEXT NOT NULL DEFAULT '';
ALTER TABLE character_records ADD COLUMN party_name TEXT NOT NULL DEFAULT '';

-- 계정 내 부캐 목록 (Stage 3)
CREATE TABLE IF NOT EXISTS sub_characters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_label TEXT NOT NULL DEFAULT '계정1',
  character_id TEXT NOT NULL DEFAULT '',
  character_name TEXT NOT NULL DEFAULT '',
  server_name TEXT NOT NULL DEFAULT '',
  character_class TEXT NOT NULL DEFAULT '',
  gender_name TEXT NOT NULL DEFAULT '',
  guild_name TEXT NOT NULL DEFAULT '',
  level INTEGER,
  exp_total INTEGER,
  adena INTEGER,
  location TEXT NOT NULL DEFAULT '',
  login_time TEXT NOT NULL DEFAULT '',
  logout_time TEXT NOT NULL DEFAULT '',
  is_online INTEGER,
  is_active INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, account_label, character_name)
);
CREATE INDEX IF NOT EXISTS idx_subchars_user ON sub_characters(user_id, is_active DESC, level DESC);

-- 시간별 성장/위치/접속 샘플 로그 (캔들 차트 및 24h 활동 타임라인용)
CREATE TABLE IF NOT EXISTS progress_samples_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  character_name TEXT NOT NULL DEFAULT '',
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  captured_at TEXT NOT NULL,
  level INTEGER,
  exp_percent REAL,
  total_adena INTEGER,
  location TEXT NOT NULL DEFAULT '',
  is_online INTEGER,
  UNIQUE(user_id, account_label, server_name, character_name, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_samples_log_user_char ON progress_samples_log(user_id, account_label, server_name, character_name, captured_at DESC);



-- LinMonitor 고급형 일일 감시 집계 (원시 화면 표본은 저장하지 않음)
CREATE TABLE IF NOT EXISTS advanced_monitor_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  character_id TEXT NOT NULL DEFAULT '',
  character_uid TEXT NOT NULL DEFAULT '',
  character_name TEXT NOT NULL,
  summary_date TEXT NOT NULL,
  monitor_state TEXT NOT NULL DEFAULT 'normal',
  min_hp_pct REAL,
  min_mp_pct REAL,
  pet_min_hp_pct REAL,
  hp_sample_count INTEGER NOT NULL DEFAULT 0,
  mp_sample_count INTEGER NOT NULL DEFAULT 0,
  pet_sample_count INTEGER NOT NULL DEFAULT 0,
  alarm_count INTEGER NOT NULL DEFAULT 0,
  hp_alarm_count INTEGER NOT NULL DEFAULT 0,
  mp_alarm_count INTEGER NOT NULL DEFAULT 0,
  pet_alarm_count INTEGER NOT NULL DEFAULT 0,
  monster_alarm_count INTEGER NOT NULL DEFAULT 0,
  redblood_alarm_count INTEGER NOT NULL DEFAULT 0,
  disconnect_count INTEGER NOT NULL DEFAULT 0,
  max_monster_count INTEGER NOT NULL DEFAULT 0,
  max_redblood_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, account_label, server_name, character_name, summary_date)
);
CREATE INDEX IF NOT EXISTS idx_advanced_monitor_character
  ON advanced_monitor_daily(user_id, account_label, server_name, character_name, summary_date DESC);


-- GameLog 장비 변경 이벤트 타임라인 (계정·서버·캐릭터별 분리)
CREATE TABLE IF NOT EXISTS equipment_change_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  character_id TEXT NOT NULL DEFAULT '',
  character_name TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'equipment_changed',
  item_name TEXT NOT NULL DEFAULT '',
  previous_enchant INTEGER,
  current_enchant INTEGER,
  captured_at TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  UNIQUE(user_id, account_label, server_name, character_id, character_name, event_type, item_name, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_equipment_events_user_character
  ON equipment_change_events(user_id, account_label, server_name, character_name, captured_at DESC);


-- Item variant price catalog. Prices are manually verified; missing values remain unpriced.
CREATE TABLE IF NOT EXISTS item_price_catalog (
  item_key TEXT PRIMARY KEY,
  identity_version INTEGER NOT NULL DEFAULT 1,
  item_name TEXT NOT NULL DEFAULT '',
  base_name TEXT NOT NULL DEFAULT '',
  item_id TEXT NOT NULL DEFAULT '',
  enchant INTEGER,
  bless TEXT NOT NULL DEFAULT '',
  bless_code TEXT,
  price_status TEXT NOT NULL DEFAULT 'unpriced',
  price_amount INTEGER,
  currency TEXT NOT NULL DEFAULT 'KRW',
  price_source TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS item_price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_key TEXT NOT NULL,
  identity_version INTEGER NOT NULL DEFAULT 1,
  price_status TEXT NOT NULL DEFAULT 'unpriced',
  price_amount INTEGER,
  currency TEXT NOT NULL DEFAULT 'KRW',
  price_source TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  changed_by INTEGER REFERENCES users(id),
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_price_history_key ON item_price_history(item_key, changed_at DESC);


-- Character asset snapshots are stored only when an item composition changes.
CREATE TABLE IF NOT EXISTS character_asset_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_label TEXT NOT NULL DEFAULT '계정1',
  server_name TEXT NOT NULL DEFAULT '',
  character_name TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  valuation_json TEXT NOT NULL DEFAULT '{}',
  UNIQUE(user_id, account_label, server_name, character_name, captured_at)
);
CREATE INDEX IF NOT EXISTS idx_asset_snapshots_character
  ON character_asset_snapshots(user_id, account_label, server_name, character_name, captured_at DESC);


-- 지갑전사 랭킹: 사용자 전체(1·2계정+부캐) 10분 단위 아데나 급증(100만+) 스냅샷 및 영구 점수 이벤트
CREATE TABLE IF NOT EXISTS wallet_adena_snapshots (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  total_adena INTEGER NOT NULL DEFAULT 0,
  baseline_adena INTEGER NOT NULL DEFAULT 0,
  baseline_at TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  sub_count INTEGER NOT NULL DEFAULT 0,
  captured_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_score_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prev_total_adena INTEGER NOT NULL,
  curr_total_adena INTEGER NOT NULL,
  delta_adena INTEGER NOT NULL,
  score_added INTEGER NOT NULL,
  interval_minutes REAL NOT NULL,
  prev_captured_at TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  event_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_wallet_score_events_user
  ON wallet_score_events(user_id, captured_at DESC);

-- 보급형(standard) · 고급형(advanced) 앱 자동 업데이트 릴리즈 메타 (파일 본문은 Cloudflare R2 pier-rot 보관)
CREATE TABLE IF NOT EXISTS app_releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product TEXT NOT NULL CHECK (product IN ('standard', 'advanced')),
  version TEXT NOT NULL,
  changelog TEXT NOT NULL DEFAULT '',
  r2_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  force_update INTEGER NOT NULL DEFAULT 0,
  max_defers INTEGER NOT NULL DEFAULT 2,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_releases_product_active
  ON app_releases(product, is_active, id DESC);

-- 회원별 PC 접속 기기(HWID) 최대 2대 기록
CREATE TABLE IF NOT EXISTS user_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hwid TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE(user_id, hwid)
);
CREATE INDEX IF NOT EXISTS idx_user_devices_hwid ON user_devices(hwid);
CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices(user_id, last_seen_at DESC);

-- 마스터 IP · 기기(HWID) 블랙리스트 차단 목록
CREATE TABLE IF NOT EXISTS security_blacklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('ip', 'hwid')),
  value TEXT NOT NULL,
  target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE(kind, value)
);
CREATE INDEX IF NOT EXISTS idx_security_blacklist_lookup ON security_blacklist(kind, value);
