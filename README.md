# PizzaHub Server

PizzaHub is a pizza marketplace with three roles: **customer**, **vendor** and **admin**. This repository is the REST API of the project, built with Express and MongoDB.

## Links

- Live website: [LIVE_URL](https://pizza-hub-by-hasib.vercel.app/)
- Live API: [API_URL](https://pizza-hub-server-silk.vercel.app/)
- Client repo: [CLIENT_REPO_URL](https://github.com/hasibsiam119/pizzaHub-client)
- Server repo: [SERVER_REPO_URL](https://github.com/hasibsiam119/PizzaHub-server)

## Important Features

- **JWT authentication** – protected routes verify a Bearer token using the JWKS endpoint of the client's auth service.
- **Role-based access** – separate middleware for `vendor` and `admin` roles, plus a customer check for placing orders. Blocked users are rejected on every protected route.
- **Menu management** – vendors create, update and delete their own menu items; new items wait for admin approval before they appear in the public menu.
- **Orders** – customers place orders, track and cancel pending orders; vendors accept or reject them.
- **Admin management** – admins can search users, block/unblock them, approve or reject menu items, delete items and view transactions.
- **Free and Premium plans** – free vendors can have at most 3 active menu items; premium vendors have no limit.
- **Stripe premium payment** – a Stripe checkout session is verified and a paid vendor is upgraded to Premium.

## Technology Stack

| Package | Purpose |
| --- | --- |
| `express` | Web framework for the REST API and routes |
| `mongodb` | Official MongoDB driver for all database queries |
| `cors` | Allows requests from the client application |
| `dotenv` | Loads environment variables from the `.env` file |
| `jose` | Verifies JWT access tokens with the remote JWKS |
| `stripe` | Talks to Stripe to verify checkout payments |

## API Endpoints

All endpoints return JSON. "Logged in" means a valid JWT is required.

| Method | Path | Access | Description |
| --- | --- | --- | --- |
| GET | `/` | Public | Health check, returns "Hello World!" |
| GET | `/menu` | Public | Approved and active menu items; supports `search`, `category`, `location` and `sort` (`price_asc`, `price_desc`) |
| GET | `/menu/featured` | Public | Six newest approved and active menu items |
| GET | `/menu/:id` | Public | One approved menu item, including the vendor's premium status |
| POST | `/menu` | Vendor | Create a menu item (saved as `pending` for admin approval) |
| GET | `/menu/vendor/:vendorId` | Vendor | All menu items of the logged-in vendor |
| PATCH | `/menu/:id` | Vendor | Update own menu item; edits send it back to `pending` |
| DELETE | `/menu/:id` | Vendor | Delete own menu item |
| POST | `/orders` | Logged in (customer) | Place an order for an approved menu item |
| GET | `/orders` | Logged in | Orders placed by the logged-in user |
| GET | `/orders/overview` | Logged in | Total, pending, accepted and rejected counts of own orders |
| GET | `/orders/:id` | Logged in | Details of own order |
| PATCH | `/orders/:id/cancel` | Logged in | Cancel own order if it is still `pending` |
| GET | `/vendor/orders` | Vendor | All orders received by the logged-in vendor |
| PATCH | `/vendor/orders/:id` | Vendor | Accept or reject a pending vendor order |
| GET | `/vendor/overview` | Vendor | Menu and order counts plus current plan (Free/Premium) |
| GET | `/admin/users` | Admin | All users; supports `search` (name or email) and `role` |
| PATCH | `/admin/users/:id` | Admin | Block or unblock a user (cannot change own account) |
| GET | `/admin/menu` | Admin | All menu items; supports `search`, `status` and `category` |
| PATCH | `/admin/menu/:id` | Admin | Set an item's status to `pending`, `approved` or `rejected` |
| DELETE | `/admin/menu/:id` | Admin | Delete any menu item |
| GET | `/admin/transactions` | Admin | All payments with the related vendor's name and email |
| GET | `/admin/overview` | Admin | Totals for users, vendors, customers, menu items and payments |
| POST | `/payments/checkout-verify` | Public | Verify a Stripe checkout session, save the payment and mark the vendor as premium |

## Installation

1. Clone the server repository.
2. Install the dependencies:

   ```bash
   npm install
   ```

3. Create a `.env` file in the project root and fill in the variables listed below.
4. Make sure a MongoDB database is available for the `BETTER_AUTH_DB_URL` connection string.

## Run Locally

`package.json` has no `start` script, so run the server directly with Node:

```bash
node index.js
```

The server listens on `PORT` (default `8000`) and prints the port when it starts. The API is then available at `http://localhost:8000`.

## Environment Variables

| Name | Description |
| --- | --- |
| `PORT` | Port the server listens on (optional, defaults to `8000`) |
| `BETTER_AUTH_DB_URL` | MongoDB connection string (database `pizzahub` is used) |
| `CLIENT_URL` | Base URL of the client app, used to fetch JWKS for token verification |
| `STRIPE_SECRET_KEY` | Stripe secret key for verifying checkout sessions |

No secrets are included in this repository; `.env` is ignored by Git.
