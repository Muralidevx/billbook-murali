# BillBook by murali

GST billing, stock and accounts for a building hardware shop. Node.js and SQLite, with no npm packages to install.

## Try it on your computer

Needs Node.js 22.13 or newer.

```bash
npm start
```

Open http://localhost:3000 and fill in your business. To look around with sample data instead, use a separate folder:

```bash
DATA_DIR=data-demo npm run demo && DATA_DIR=data-demo npm start
```

`npm test` runs the checks.

## Put it on Azure (free F1 plan)

```bash
az login
```

```bash
./deploy/azure-deploy.sh your-app-name
```

The script shows your subscription and asks before it creates anything. At the end it prints the address and a **setup key**. Open the address straight away and create your admin account with that key. Run the same command again to publish changes; your data stays.

### What the free plan means

- The app sleeps when nobody uses it. The first page after that is slow.
- There is a daily limit on processor time (60 minutes). If you reach it, the site stops until the next day.
- There is 1 GB of storage and no custom domain. Your address is `your-app-name.azurewebsites.net` or similar.
- Microsoft does not promise uptime on this plan. If your shop depends on the app, move to B1 (paid): `az appservice plan update -g billbook-rg -n billbook-free --sku B1`

### SQLite on Azure

Azure keeps `/home` on a network disk where SQLite's file locks fail. The script sets `DB_VFS=unix-none`, which turns the locks off. That is safe only with **one** running copy of the app, so **never scale out to 2 or more instances**. During an update the new copy takes over and the old one stops saving.

### Backups

The app keeps 7 daily copies in `/home/billbook/backups`, but they are on the same Azure disk. Download your own copy every week from **Settings > Backup**.

## Settings (environment variables)

| Name | Use |
|---|---|
| `PORT` | Web port, 3000 if not set |
| `DATA_DIR` | Where the database is kept, `data` if not set |
| `SETUP_KEY` | If set, the first-time setup asks for it |
| `DB_VFS` | `unix-none` on Azure only. Needs Node 24 |
| `NODE_ENV` | `production` turns on secure cookies, so the site must use https |

## Where things are

- `public/js/gst.js`: GST rates, tax calculation, states, document types
- `src/docs.js`: saving bills, payments, returns, stock cost
- `src/reports.js`: all reports, including GSTR-1 and GSTR-3B
- `src/db.js`: tables, backups
- `public/js/invoice.js`: how bills look

Libraries included: [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (MIT) and the [Mukta](https://github.com/EkType/Mukta) font (OFL).
