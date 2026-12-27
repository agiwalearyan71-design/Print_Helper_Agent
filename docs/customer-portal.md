# Customer print portal foundation

Customer URL: /print?shop=CAFE-<generated-code> (linked from the shop-owner overview). Public API returns only the active/trial shop name, code and accepting state; no user, payment or device information. Suspended and expired shops are unavailable.

The responsive page reads an unencrypted PDF of up to 10 MB and 500 pages locally in the browser using pdf-lib, allows paper size, colour, sides and copy count, and calculates printed pages and paper sheets. No document bytes are transmitted to the server. There is intentionally no order creation, price calculation or payment in this branch. Submission remains disabled until validated secure upload storage, price snapshots, gateway/cash confirmation, file cleanup and job dispatch are implemented and tested.

Do not advertise this branch as an operational printing service.
