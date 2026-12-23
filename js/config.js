/* =========================================================
   config.js — 接続先の設定（Supabase）
   ここに書くのは「公開用キー（publishable / anon）」だけです。
   秘密のキー（service_role）やデータベースのパスワードは絶対に書かないでください。
   公開用キーは画面に見える前提の鍵です。データの保護は Supabase 側の RLS で行います。
   ========================================================= */
window.SUPABASE_CONFIG = {
  url: 'https://rjehfikyrcoermiotphu.supabase.co',
  anonKey: 'sb_publishable_9JbOuHRYcBh9iP1VRiaFwg_kAtHj17t'
};
