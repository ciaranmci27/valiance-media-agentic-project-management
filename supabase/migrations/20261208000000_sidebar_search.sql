-- Settings > Workspace > Sidebar: whether the sidebar shows the Search entry
-- (under Notifications). On for every workspace until an Owner turns it off;
-- Ctrl K / Cmd K opens search either way.
--
-- Additive and safe to run twice. The previous release's code never reads it.

ALTER TABLE pm.workspace_brand
  ADD COLUMN IF NOT EXISTS sidebar_search boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN pm.workspace_brand.sidebar_search IS
  'The sidebar shows the Search entry; Ctrl K / Cmd K opens search either way.';
