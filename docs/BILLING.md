# Payment rehearsal

Billing is off by default. This build supports a one-off **test-mode** retest credit on a free account. It has no live credential path, subscriptions, tax engine or customer invoices. Do not collect customer money with it.

Use an isolated, disposable controller database and a dedicated Stripe test environment. Keep the test secrets in the controller's secret store. Set LOADPARTY_BILLING to stripe-test and configure STRIPE_TEST_KEY, STRIPE_TEST_WEBHOOK_SECRET, RETEST_CURRENCY (eur, usd or gbp) and RETEST_AMOUNT_MINOR. Select the amount explicitly. The automated fixtures use fictional values.

1. Configure the provider's test webhook on POST /api/billing/webhook. Subscribe to checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, checkout.session.expired and charge.refunded.
2. Sign in with an eligible free account. GET /api/billing/config reports availability and unused credit count. POST /api/billing/checkout requires a browser session and Idempotency-Key. The redirect must be to the Stripe checkout origin.
3. Reconcile test session, payment intent, order and event IDs. Success requires a verified event with a matching session, currency, amount and order. The return URL grants nothing. Duplicate deliveries must leave one unit. Test a failed payment and expiry, then reverse a separate paid transaction. A partial refund conservatively revokes the whole unused unit. Review consumed refunds manually.
4. After the monthly allowance runs out, verify that one extra run uses that credit. A cancellation before dispatch restores it. Termination after dispatch consumes it. Reconcile event and order ledgers against the provider before and after restoring a backup.

Use a separate provider sandbox for rehearsal. Do not attach this database to live workloads. The mocks do not establish processor settlement, dispute handling, cancellation of an existing subscription, customer-tamper resistance or operational reconciliation.

- [Stripe Checkout fulfilment](https://docs.stripe.com/checkout/fulfillment)
- [Stripe webhooks](https://docs.stripe.com/webhooks)
- [Stripe event types](https://docs.stripe.com/api/events/types)
