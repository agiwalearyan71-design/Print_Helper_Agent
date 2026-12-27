# Shop-owner workspace

Open /shop rather than the platform admin root. A cafe_owner signs in with their account created by the administrator. Shop identity is derived from the authenticated session, never from a browser-supplied shop ID. Server authorization checks trial expiry and suspension. The dashboard shows the shop's own order, device and subscription records, plus all-time order/payment aggregates. Owners may pause or resume accepting orders; this mutation is logged.

This increment does not implement uploads, manual/online payment confirmation, printer setup, counter QR, reporting exports, rate configuration or document rendering. Those require dedicated branches. Recent lists are limited. No customer documents or payment gateway keys are returned by the shop API.
