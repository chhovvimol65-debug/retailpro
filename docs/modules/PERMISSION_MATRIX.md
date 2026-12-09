# RetailPro Permission Matrix (Phase 1 Baseline)

Precedence Rule: **Explicit User Deny > Explicit User Allow > Role Permission > Default Deny**.

| Permission Key | Admin | Manager | Cashier | Stock Keeper |
| :--- | :---: | :---: | :---: | :---: |
| `dashboard.view` | Allow | Allow | Allow | Allow |
| `products.view` | Allow | Allow | Allow | Allow |
| `products.create` | Allow | Allow | — | Allow |
| `products.edit` | Allow | Allow | — | Allow |
| `products.delete` | Allow | — | — | — |
| `inventory.view` | Allow | Allow | Allow | Allow |
| `inventory.adjust` | Allow | Allow | — | Allow |
| `inventory.approve` | Allow | Allow | — | — |
| `purchases.view` | Allow | Allow | — | Allow |
| `purchases.create` | Allow | Allow | — | Allow |
| `purchases.approve` | Allow | Allow | — | — |
| `pos.access` | Allow | Allow | Allow | — |
| `pos.discount` | Allow | Allow | — | — |
| `sales.void` | Allow | Allow | — | — |
| `cod.waybill.manage` | Allow | Allow | Allow | Allow |
| `cod.variance.approve` | Allow | Allow | — | — |
| `expenses.create` | Allow | Allow | — | — |
| `expenses.approve` | Allow | Allow | — | — |
| `payments.supplier.create` | Allow | Allow | — | — |
| `reports.view` | Allow | Allow | — | — |
| `reports.export` | Allow | Allow | — | — |
| `users.manage` | Allow | — | — | — |
| `roles.manage` | Allow | — | — | — |
| `settings.manage` | Allow | — | — | — |
| `audit.view` | Allow | Allow | — | — |
| `backups.manage` | Allow | — | — | — |
