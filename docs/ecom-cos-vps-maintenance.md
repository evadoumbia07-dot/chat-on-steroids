# CoS VPS maintenance fence (integration candidate)

This change is not an installer and is not deployed. It supplements the existing
privileged VPS maintenance procedure; do not create a second scheduler or service.
The root-owned backup directory and exact graphical unit already exist. The
condition drop-in prevents fresh graphical service starts during the critical
window, including starts requested by an external watcher. It does not stop a
running service, cancel a job which already passed conditions, or fence manually
launched applications.

Prerequisites: exact owner-approved maintenance scope, canonical admission where
applicable, native idle/drain attestation, installed package and rollback digest,
effective unit condition independently verified, secure local profile/keyring
handling, owner-admin authority. Use the existing upgrader. Do not override a
policy denial or use an unverified archive.

Sequence under its exclusive maintenance admission:
1. Install/reload the proposed drop-in through the approved host maintenance
   channel and verify the actual unit has the exact condition.
2. Hold MaintenanceGate; begin with immutable transaction and package digests.
   Confirm fence visible. Stop only the approved graphical/owner-view units,
   verify no pending start job and no profile writers, including external Chrome.
3. Take a new private consistent backup, compare and hash it. Install the pinned
   package, verify exact installed payload while the fence remains active.
4. Existing trusted adapter calls allow_boot with its real disk/backup readback.
   Start the same unit, validate secure keyring, native API, tunnel and browser
   connection. Never interpret a PID or HTTP readiness alone as worker acceptance.
5. On failed runtime verification, re-inhibit before a verified rollback stop.
   Restore the same verified profile backup and package, verify disk readback,
   allow rollback boot and check runtime. Archive the receipt only on proof.

No TTL: an interrupted update may leave the fence active. The existing supervisor
must report maintenance/needs-reconciliation rather than clearing it or retrying
indefinitely. Recovery must inspect the exact receipt and actual package/profile
state; do not remove a fence just to free capacity. If a crash occurs between
record publication and marker removal, retain the marker and reconcile. An
unverified runtime after boot leaves the transaction open. Tests exercise the
gate's file semantics with fake readback callbacks; they do not prove a systemd
deployment or native profile migration. The old 2.1.55 package remains unchanged.
