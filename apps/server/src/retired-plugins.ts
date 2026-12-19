/** Retired packages cannot return through old release artifacts or resubmission. */
export function isRetiredPlugin(id: unknown, packageName?: unknown) {
  return id === "lumo.office" || packageName === "@lumo-app/office";
}

/** Called inside database initialization's transaction, including existing catalogs. */
export function retireOfficePlugin(db) {
  const now = Date.now();
  const releases = db
    .prepare(
      "UPDATE releases SET status='withdrawn',review_notes='协作办公室已停止提供',reviewed_at=? WHERE plugin_id IN (SELECT id FROM plugins WHERE id='lumo.office' OR package_name='@lumo-app/office') AND status!='withdrawn'",
    )
    .run(now);
  const plugins = db
    .prepare(
      "UPDATE plugins SET status='withdrawn',updated=? WHERE (id='lumo.office' OR package_name='@lumo-app/office') AND status!='withdrawn'",
    )
    .run(now);
  return { plugins: plugins.changes, releases: releases.changes };
}
