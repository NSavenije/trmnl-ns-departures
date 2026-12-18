# trmnl/trmnl-secrets

Not managed by Argo CD and never committed - create it directly against the
cluster so the values never touch git, CI logs or chat history:

```sh
kubectl -n trmnl create secret generic trmnl-secrets \
  --from-literal=NS_API_KEY=... \
  --from-literal=TRMNL_WEBHOOK_URL=https://trmnl.com/api/custom_plugins/...
```

Both are required - the job exits 1 without them.

The `forgejo-registry` image-pull secret in the same namespace is likewise
created directly, not via git:

```sh
kubectl -n trmnl create secret docker-registry forgejo-registry \
  --docker-server=git.noudsavenije.nl \
  --docker-username=<forgejo username with read:package> \
  --docker-password=<package pull token>
```

See the deploy workflow for the equivalent push-side credentials
(`FORGEJO_PACKAGE_USERNAME` / `FORGEJO_PACKAGE_TOKEN` repo secrets).
