## 2.1.0
* Added `tinify.fromStream()` and `source.toStream()` to stream images in and out without buffering them in memory (#16).
* Fixed `Content-Length` for JSON bodies with non-ASCII characters (e.g. URLs or store paths), which were cut off.
* Fixed `fromBuffer()` with a plain `Uint8Array`, which was sent as JSON instead of raw bytes.
* A connection that drops while a response is being read is now retried, also on older Node versions that only report `aborted`.
* The type declarations now reference Node's `stream` module, so TypeScript users need `@types/node`.
* Dropped support for Node.js 14. The minimum version is now Node.js 16.

## 2.0.0
* **Breaking:** removed the bundled CA certificate chain. TLS connections now use Node.js's default trust store, so custom roots should be supplied via `NODE_EXTRA_CA_CERTS` or `--use-system-ca`.
* Removed the `update-cacert.sh` script.

## 1.9.0
* Added `tinify.Format` constants for the media types `convert` accepts. `SupportedImageTypes` is now derived from them.

## 1.8.3
* add JXL to supported image formats
* add node 26 as test target

## 1.8.2
* Removed the `GET` with body HTTP call that was being made when obtaining the results of a compression and transforming at the same time. Replaced with `POST` in order to prepare for deprecation of `GET` with body interface from API.
* Updated dependencies.

## 1.8.1
* Set minimum node engine to v14 in package.json
* Update examples in README
* Test the code on node 24

## 1.8.0
* Refine convert TypeScript types and add type tests
* Replace unmaintained proxying-agent with [https-proxy-agent](https://github.com/TooTallNate/proxy-agents/tree/main/packages/https-proxy-agent)
* remove data/cacert.pem and inline the bundle in a JS file for maximum compatibility

## 1.7.0
* Added convert and transform functions
* Added function to get the file extension

## 1.6.0
* Rewrite in TypeScript to provide automatically generated and tested types.
* Drop support for NodeJS 4.0 and below (end of life).

## 1.5.0
* Retry failed requests by default.
* Drop support for NodeJS 0.12 and below (end of life).

## 1.4.0
* Support for HTTP proxies.
