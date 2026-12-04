-- Small fixes.
--
-- business_settings.projects_mode's column comment still said home_only was
-- stored for a later release and read as projects_and_home. It is live since
-- 2.0.66: the workspace runs as its home project (its tabs become the
-- sidebar, there is no Projects page) and other projects are hidden, never
-- deleted. The comment now says so.
--
-- Additive and safe to run twice: a comment only, no data or behavior.

COMMENT ON COLUMN pm.business_settings.projects_mode IS
  'Settings > Workspace > Projects: projects_only hides the home project (never deletes it); projects_and_home (the default) shows it first; home_only runs the workspace as the home project alone (its tabs become the sidebar, no Projects page) and hides every other project, never deleting it. Owners only.';
