# Deploying a built bundle

> **Unverified draft.** Carried over from earlier documentation on 2026-12-30.
> This is the standard Meteor bundle procedure; the exact settings file and any
> workflow-package activation for your deployment have not been re-checked
> here.

`meteor run` starts a local MongoDB for you. A built bundle does not. You must
supply `MONGO_URL` yourself.

```bash
# confirm that minification does not break anything
meteor run --settings settings/settings.nodeonfhir.json --production

# build the application
meteor build --directory ../output

# install the bundle's server dependencies
cd ../output/bundle/programs/server
npm install

# point the server at its database and public address
export MONGO_URL='mongodb://user:password@host:port/databasename'
export ROOT_URL='http://example.com'
export PORT=4200

# pass the settings file as an environment variable
export METEOR_SETTINGS="$(cat /path/to/settings.nodeonfhir.json)"

# run the node server
cd ../..
node main.js
```

| Variable | Purpose |
|---|---|
| `MONGO_URL` | MongoDB connection string. Required for a built bundle. |
| `ROOT_URL` | The public URL the app is served from. |
| `PORT` | The port the node server listens on. |
| `METEOR_SETTINGS` | The contents of the settings JSON file. |

For process supervision, see the PM2 recipe in [`COOKBOOK.md`](../../COOKBOOK.md).
