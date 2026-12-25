# Functional administrator API

Uses authenticated server-side role checks for all actions. Create shops with a ten-day trial and initial cafe owner password; activate/suspend, extend trial, pause/resume orders, revoke shop sessions, revoke individual sessions, and change device status. Every mutation is audited in the same database transaction. Shop suspension revokes its sessions. No payment/subscription purchase is performed by activation.

The dashboard uses stored records, not preview fixtures. It displays paid revenue for the past 30 days based on recorded paidAt, file metadata only (no object storage integration), and the most recent 500 audit events. Lists currently have a 1,000 record ceiling; server-side pagination and full scale testing are required before larger rollout. The app has no print order creation or payment settlement yet. Renewal, password recovery/reset and physical file deletion remain disabled pending those dedicated implementations.
