<div align="center">

# Trimly Server (I)

**REST API Backend for the Trimly Salon, Barbershop & Wellness Booking Platform**

Express.js + MongoDB API powering service management, date-based bookings, idempotent Stripe Checkout verification, and cross-service Better Auth JWT/JWKS authorization.

[![Live API](https://img.shields.io/badge/Live_API-trimly--server--one.vercel.app-18181b?style=for-the-badge&logo=vercel&logoColor=white)](https://trimly-server-one.vercel.app/)
[![Live Client](https://img.shields.io/badge/Live_App-trimly--salon.vercel.app-0a0a0a?style=for-the-badge&logo=nextdotjs&logoColor=white)](https://trimly-salon.vercel.app/)
[![Server Repo](https://img.shields.io/badge/Server-GitHub-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/delusionalSpringTail/trimly-server)
[![Client Repo](https://img.shields.io/badge/Client-GitHub-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/delusionalSpringTail/trimly-salon)

<br />

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express.js-000000?style=flat-square&logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=flat-square&logo=mongodb&logoColor=white)
![jose](https://img.shields.io/badge/jose-JWKS_%2F_JWT-111111?style=flat-square)
![Stripe](https://img.shields.io/badge/Stripe-635BFF?style=flat-square&logo=stripe&logoColor=white)
![Vercel](https://img.shields.io/badge/Vercel-000000?style=flat-square&logo=vercel&logoColor=white)

</div>

---

## Key Features

- **Cross-Service JWT Verification (`jose`)** — Validates `Authorization: Bearer <token>` headers against Better Auth's public keys at `${CLIENT_URL}/api/auth/jwks` with a module-level cached `createRemoteJWKSet` instance.
- **Live Account & Role Lookup** — Every protected request verifies that the user still exists in MongoDB and loads their authoritative `role` (`admin`, `staff`, or `user`), blocking deleted/removed accounts immediately even before token expiry.
- **Spoof-Proof Ownership & Authorization** — Protected endpoints derive `userId`, `userEmail`, and self-delete checks strictly from `req.user` instead of trusting client request bodies or query parameters.
- **Regex-Safe Service Search & Filtering** — Supports category, status, service name, address, free-text `$or` search (with escaped regex input), and ascending/descending price sorting.
- **Authoritative Booking Snapshots** — Booking creation validates that a service exists and is `active`, then copies pricing, deposit, duration, and provider details directly from the `services` collection.
- **Idempotent Stripe Payment Verification** — Verifies Checkout Sessions directly with Stripe's API, checks booking/user metadata ownership, prevents duplicate records (including `11000` race handling), saves payment logs, and updates bookings to `paid`.
- **Cascading User Removal** — Admin user deletion prevents self-deletion and purges linked Better Auth `session` and `account` records so removed users cannot reuse old credentials.

---

## Tech Stack

| Layer                         | Technologies                                                          |
| :---------------------------- | :-------------------------------------------------------------------- |
| **Runtime & Framework**       | Node.js (ESM), Express.js                                             |
| **Database**                  | MongoDB (native `mongodb` driver — `trimly` database)                 |
| **Authentication / Security** | `jose` (`createRemoteJWKSet`, `jwtVerify`) verifying Better Auth JWTs |
| **Payments**                  | Stripe Node SDK (Checkout Session verification)                       |
| **Middleware & Config**       | `cors`, `dotenv`                                                      |
| **Hosting**                   | Vercel (exports Express `app` as default)                             |

---

## Authentication & Authorization Flow

```mermaid
flowchart LR
    C[Next.js Client<br/>trimly-salon] -->|Bearer JWT| V[verifyToken Middleware]
    V -->|Cached JWKS Keys<br/>/api/auth/jwks| C
    V -->|Verify Signature & Lookup User| DB[(MongoDB<br/>user collection)]
    DB -->|Attach req.user<br/>id, email, name, role| R[verifyRole / Ownership Check]
    R -->|Authorized| H[Route Handler]
    R -->|Missing / Invalid / Deleted| E401[401 Unauthorized]
    R -->|Wrong Role / Not Owner| E403[403 Forbidden]
```

### Middleware Behavior

- **`verifyToken`** — Requires an `Authorization: Bearer <token>` header, verifies the token via cached JWKS, fetches the user record from MongoDB, and attaches `req.user`. Returns `401` on missing, invalid, expired, or removed-user tokens.
- **`verifyRole(roles)`** — Guards role-restricted routes (such as `admin` catalog and user endpoints) and returns `403 Forbidden` if `req.user.role` is not allowed.

---

## Database Collections (`trimly`)

| Collection | Purpose                                                                              |
| :--------- | :----------------------------------------------------------------------------------- |
| `services` | Salon, barbershop, skincare, nail, and wellness service listings                     |
| `booking`  | Customer appointment records with snapshotted service/provider info and status flags |
| `user`     | Better Auth user documents (queried for authoritative role and existence checks)     |
| `payments` | Verified Stripe Checkout payment records                                             |
| `session`  | Better Auth session documents (cleared on admin user deletion)                       |
| `account`  | Better Auth linked account documents (cleared on admin user deletion)                |

---

## API Reference

**Production Base URL:** `https://trimly-server-one.vercel.app`  
**Local Base URL:** `http://localhost:8000`

### Health Check

| Method | Endpoint | Access | Description                                      |
| :----- | :------- | :----- | :----------------------------------------------- |
| `GET`  | `/`      | Public | Returns `"Hello backend!"` health check response |

### Services

| Method   | Endpoint        | Access  | Description                                   |
| :------- | :-------------- | :------ | :-------------------------------------------- |
| `GET`    | `/services`     | Public  | List services with optional query filters     |
| `GET`    | `/services/:id` | Public  | Get a single service by MongoDB `ObjectId`    |
| `POST`   | `/services`     | `admin` | Create a new service (`201 Created`)          |
| `PATCH`  | `/services/:id` | `admin` | Update allowed service fields with validation |
| `DELETE` | `/services/:id` | `admin` | Delete a service by `ObjectId`                |

**`GET /services` Query Parameters**

- `category` — Exact category match (e.g., `spa-massage`, `haircut-styling`)
- `status` — Exact status match (`active`, `inactive`, `draft`)
- `serviceName` — Case-insensitive partial match (regex-escaped)
- `address` — Case-insensitive partial match (regex-escaped)
- `search` — Case-insensitive search across `serviceName`, `category`, `address`, and `status`
- `sort` — `price-asc` or `price-desc`

**`PATCH /services/:id` Updatable Fields**

- Validated scalars: `serviceName` (non-empty), `status` (`active` | `inactive` | `draft`), `durationMinutes` (`> 0`), `price` (`>= 0`), `securityDeposit` (`>= 0`), `instantBook` (boolean)
- Strings: `category`, `area`, `address`, `overview`, `providerName`, `providerEmail`, `providerImage`
- String arrays: `images`, `audience`, `accessAndFacilities`, `bookingPerks`, `awards`

### Bookings

| Method  | Endpoint        | Access                    | Description                                                               |
| :------ | :-------------- | :------------------------ | :------------------------------------------------------------------------ |
| `POST`  | `/bookings`     | Authenticated             | Create a pending booking bound to `req.user` (`201 Created`)              |
| `GET`   | `/bookings`     | Authenticated             | `admin`/`staff` see all (optional `?userId=`); `user` sees only their own |
| `GET`   | `/bookings/:id` | Owner / `staff` / `admin` | Fetch a single booking (`403` for other users)                            |
| `PATCH` | `/bookings/:id` | Owner / `staff` / `admin` | Update appointment or payment status with role/state checks               |

**`POST /bookings` Body**

```json
{
  "serviceId": "67f1234567890abcdef12345",
  "bookingDate": "2026-12-25",
  "userName": "Optional display name fallback"
}
```

**`GET /bookings` Query Parameters**

- `userId` — Filter by user ID _(applied for `admin` / `staff` only; regular users are locked to `req.user.id`)_
- `appointmentStatus` — `pending`, `confirmed`, or `canceled`
- `paymentStatus` — `unpaid` or `paid`

**`PATCH /bookings/:id` Rules**

- **`user` (owner)** — Can only set `appointmentStatus: "canceled"` on their own `pending` bookings.
- **`staff`** — Can update `appointmentStatus` (`pending`, `confirmed`, `canceled`).
- **`admin`** — Can update both `appointmentStatus` and `paymentStatus` (`paid` requires an effective status of `confirmed` and cannot already be `paid`).

### Payments

| Method | Endpoint                    | Access                          | Description                                                              |
| :----- | :-------------------------- | :------------------------------ | :----------------------------------------------------------------------- |
| `POST` | `/payments/checkout-verify` | Authenticated (owner / `admin`) | Verify a Stripe Checkout Session, store payment, and mark booking `paid` |
| `GET`  | `/payments`                 | Authenticated                   | `admin` sees all (optional `?userId=`); others see only their own        |

**`POST /payments/checkout-verify` Body**

```json
{
  "sessionId": "cs_test_..."
}
```

- Verifies `status === "complete"` and `payment_status === "paid"` directly against Stripe.
- Confirms `metadata.userId` matches `req.user.id` (unless caller is `admin`).
- Idempotent: repeat calls with the same `sessionId` return `alreadyVerified: true` without creating duplicate records.

**`GET /payments` Query Parameters**

- `userId` — Filter by user ID _(`admin` only; non-admins are locked to `req.user.id`)_
- `payment_status` — Filter by Stripe payment status (e.g., `paid`)

### Users

| Method   | Endpoint     | Access  | Description                                                                              |
| :------- | :----------- | :------ | :--------------------------------------------------------------------------------------- |
| `GET`    | `/users`     | `admin` | List all users sorted newest first (`createdAt: -1`)                                     |
| `DELETE` | `/users/:id` | `admin` | Delete/block a user (self-deletion blocked) and remove linked `session` & `account` docs |

---

## Error Responses

| Status | Meaning                                                                                                        |
| :----- | :------------------------------------------------------------------------------------------------------------- |
| `400`  | Invalid `ObjectId`, missing required fields, or invalid state transition (e.g., canceling a confirmed booking) |
| `401`  | Missing/malformed Bearer token, invalid or expired JWT, or deleted account                                     |
| `403`  | Valid session, but insufficient role or not the resource owner                                                 |
| `404`  | Service, booking, or user not found                                                                            |
| `500`  | Unhandled server or auth configuration error (e.g., missing `CLIENT_URL`)                                      |

---

## Environment Variables

Create a `.env` file in the root of `trimly-server`:

```env
MONGODB_URI=your_mongodb_connection_string
STRIPE_SECRET_KEY=sk_test_...
CLIENT_URL=http://localhost:3000
PORT=8000
```

| Variable            | Required | Description                                                                              |
| :------------------ | :------: | :--------------------------------------------------------------------------------------- |
| `MONGODB_URI`       |   Yes    | MongoDB Atlas or local connection string (connects to the `trimly` database)             |
| `STRIPE_SECRET_KEY` |   Yes    | Stripe secret key used to retrieve and verify Checkout Sessions                          |
| `CLIENT_URL`        |   Yes    | Frontend origin **without a trailing slash** used to fetch `${CLIENT_URL}/api/auth/jwks` |
| `PORT`              |    No    | Local server port (defaults to `8000`)                                                   |

> **Production values on Vercel:** Set `CLIENT_URL=https://trimly-salon.vercel.app` (no trailing slash) so JWKS verification works against your deployed frontend.

---

## Getting Started (Local Development)

**Prerequisites:** Node.js (v18+), a MongoDB database, a Stripe test account, and the running [`trimly-salon`](https://github.com/delusionalSpringTail/trimly-salon) frontend (needed for `/api/auth/jwks`).

```bash
git clone https://github.com/delusionalSpringTail/trimly-server.git
cd trimly-server
npm install
# Add your .env file (see Environment Variables above)
npm run dev
```

### Quick Smoke Test

1. Visit `http://localhost:8000/` — should return `Hello backend!`.
2. Visit `http://localhost:8000/services` — should return a JSON array of services.
3. Visit `http://localhost:8000/users` without an `Authorization` header — should return `401 Unauthorized`.

---

## Deployment & Hardening Notes

- **Vercel Deployment:** The entry file exports `app` as default so it can run on Vercel. Set `MONGODB_URI`, `STRIPE_SECRET_KEY`, and `CLIENT_URL` in your Vercel project environment variables.
- **Recommended MongoDB Index:** Add a unique index on `payments.sessionId` in MongoDB so concurrent verification requests are strictly deduplicated at the database level.
- **Optional CORS Restriction:** Update `app.use(cors())` to `app.use(cors({ origin: clientUrl }))` if you want to restrict browser requests exclusively to your frontend origin.

---

## Repositories & Links

- **Live Backend API:** [trimly-server-one.vercel.app](https://trimly-server-one.vercel.app/)
- **Live Frontend App:** [trimly-salon.vercel.app](https://trimly-salon.vercel.app/)
- **Server Repository:** [github.com/delusionalSpringTail/trimly-server](https://github.com/delusionalSpringTail/trimly-server)
- **Client Repository:** [github.com/delusionalSpringTail/trimly-salon](https://github.com/delusionalSpringTail/trimly-salon)

---

## Author

Built by **[@delusionalSpringTail](https://github.com/delusionalSpringTail)** - Iqbal Hasan

## License

This project is open for learning and portfolio reference.
