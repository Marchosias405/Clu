# Hosted database changes

Treat Clu's hosted Development, Preview and Production databases as student data. Before a hosted migration, verify the project reference, read every pending SQL file, and test the plan on a disposable local database. Include dependent objects, triggers and cascading actions in the review.

Stop before any operation that could remove or overwrite existing data, drop or replace database objects, widen access to private data, reset a database, or weaken a database safeguard. Also stop if Supabase presents a permanent-data-loss warning. Show the maintainer the exact project, migration or command, affected objects and rows, intended effect, and recovery plan. Get their explicit approval for that specific operation before submitting or confirming it. A feature request, a prior approval, and an approved change on another environment each require a fresh decision when the destructive operation differs.

These rules apply to the dashboard, CLI, connected tools and scripts. Automation must never grant itself a maintenance unlock, post the owner's migration approval, repair migration history to pass a check, or retry a blocked operation through another interface. Use read-only queries and disposable local fixtures to diagnose a refusal. Keep ordinary account and retention operations on their existing application paths.
