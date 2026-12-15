"use strict"

/* These tests talk to a local HTTPS server over real sockets, without nock
   or a fake https.request, so that timing and connection handling are the
   real thing. The server uses a throwaway self-signed certificate that
   `npm test` generates with openssl; it is not committed. */

const tinify = require("../lib")
const assert = require("chai").assert

const crypto = require("crypto")
const fs = require("fs")
const http = require("http")
const https = require("https")
const net = require("net")
const stream = require("stream")

const KEY = fs.readFileSync(__dirname + "/localhost-key.pem")
const CERT = fs.readFileSync(__dirname + "/localhost-cert.pem")

function wait(ms) {
  return new Promise(function(resolve) { setTimeout(resolve, ms) })
}

function readAll(readable) {
  return new Promise(function(resolve, reject) {
    const chunks = []
    readable.on("data", function(chunk) { chunks.push(chunk) })
    readable.on("end", function() { resolve(Buffer.concat(chunks)) })
    readable.on("error", reject)
  })
}

/* Keeps pushing data until it is destroyed. */
function endlessInput() {
  return new stream.Readable({
    read() { setImmediate(() => this.push(Buffer.alloc(16 * 1024))) }
  })
}

function listen(server) {
  const sockets = new Set()
  server.on("connection", function(socket) {
    sockets.add(socket)
    socket.on("close", function() { sockets.delete(socket) })
  })
  server.shutdown = function() {
    sockets.forEach(function(socket) { socket.destroy() })
    return new Promise(function(resolve) { server.close(resolve) })
  }
  return new Promise(function(resolve) {
    server.listen(0, "127.0.0.1", function() { resolve(server.address().port) })
  })
}

describe("Client over real sockets", function() {
  const originalEndpoint = tinify.Client.API_ENDPOINT
  const originalRetryDelay = tinify.Client.RETRY_DELAY

  let server
  let endpoint
  let routes
  let requests

  function useLocalClient() {
    /* Trust the self-signed certificate of the local server. */
    tinify.client.defaultOptions.ca = CERT
  }

  /* The usual happy path: accept the upload, then serve `output`. */
  function serve(output) {
    const uploads = []
    routes.set("POST /shrink", function(req, res) {
      readAll(req).then(function(body) {
        uploads.push({headers: req.headers, body: body})
        res.writeHead(201, {Location: endpoint + "/output/1", "Compression-Count": "12"})
        res.end("{}")
      })
    })
    routes.set("GET /output/1", function(req, res) {
      res.writeHead(200, {"Content-Type": "image/png"})
      res.end(output)
    })
    return uploads
  }

  beforeEach(function() {
    routes = new Map()
    requests = []
    server = https.createServer({key: KEY, cert: CERT}, function(req, res) {
      const name = req.method + " " + req.url
      requests.push(name)
      const handler = routes.get(name)
      if (typeof handler !== "function") {
        res.writeHead(404, {"Content-Type": "application/json"})
        return res.end('{"error":"NotFound","message":"No such route"}')
      }
      handler(req, res)
    })

    return listen(server).then(function(port) {
      endpoint = "https://127.0.0.1:" + port
      tinify.Client.API_ENDPOINT = endpoint
      tinify.Client.RETRY_DELAY = 10
      tinify.key = "valid"
      tinify.proxy = undefined
      useLocalClient()
    })
  })

  afterEach(function() {
    tinify.Client.API_ENDPOINT = originalEndpoint
    tinify.Client.RETRY_DELAY = originalRetryDelay
    tinify.proxy = undefined
    tinify.key = "valid"
    return server.shutdown()
  })

  describe("buffered requests", function() {
    it("should compress from buffer to buffer", function() {
      const uploads = serve("compressed file")

      return tinify.fromBuffer("png file").toBuffer().then(function(data) {
        assert.equal(Buffer.from(data).toString(), "compressed file")
        assert.equal(uploads.length, 1)
        assert.equal(uploads[0].body.toString(), "png file")
        assert.equal(uploads[0].headers["content-length"], "8")
        assert.equal(uploads[0].headers["authorization"], "Basic " + Buffer.from("api:valid").toString("base64"))
        assert.equal(tinify.compressionCount, 12)
      })
    })

    it("should send commands as json", function() {
      serve("compressed file")
      let received
      routes.set("POST /output/1", function(req, res) {
        readAll(req).then(function(body) {
          received = {headers: req.headers, body: body.toString()}
          res.writeHead(200, {"Content-Type": "image/png"})
          res.end("resized file")
        })
      })

      return tinify.fromBuffer("png file").resize({width: 400}).toBuffer().then(function(data) {
        assert.equal(Buffer.from(data).toString(), "resized file")
        assert.equal(received.body, '{"resize":{"width":400}}')
        assert.equal(received.headers["content-type"], "application/json")
      })
    })

    it("should pass api errors", function() {
      routes.set("POST /shrink", function(req, res) {
        req.resume()
        res.writeHead(401, {"Content-Type": "application/json"})
        res.end('{"error":"Unauthorized","message":"Credentials are invalid"}')
      })

      return tinify.fromBuffer("png file").toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.AccountError)
        assert.equal(err.status, 401)
      })
    })

    it("should retry when the connection is reset before a response", function() {
      serve("compressed file")
      let attempts = 0
      const shrink = routes.get("POST /shrink")
      routes.set("POST /shrink", function(req, res) {
        attempts += 1
        if (attempts === 1) return req.socket.destroy()
        shrink(req, res)
      })

      return tinify.fromBuffer("png file").toBuffer().then(function(data) {
        assert.equal(Buffer.from(data).toString(), "compressed file")
        assert.equal(attempts, 2)
      })
    })

    it("should retry when the connection drops while reading the body", function() {
      serve("compressed file")
      let attempts = 0
      routes.set("GET /output/1", function(req, res) {
        attempts += 1
        if (attempts === 1) {
          res.writeHead(200, {"Content-Length": "1000"})
          res.write("partial")
          return setTimeout(function() { req.socket.destroy() }, 20)
        }
        res.writeHead(200)
        res.end("compressed file")
      })

      return tinify.fromBuffer("png file").toBuffer().then(function(data) {
        assert.equal(Buffer.from(data).toString(), "compressed file")
        assert.equal(attempts, 2)
      })
    })

    it("should reject with connection error when the connection keeps failing", function() {
      routes.set("POST /shrink", function(req) { req.socket.destroy() })

      return tinify.fromBuffer("png file").toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ConnectionError)
        assert.equal(requests.length, 2)
      })
    })
  })

  describe("streamed requests", function() {
    it("should upload a stream chunked and download a stream", function() {
      const original = fs.readFileSync(__dirname + "/examples/voormedia.png")
      const output = crypto.randomBytes(1024 * 1024)
      const uploads = serve(output)

      const input = fs.createReadStream(__dirname + "/examples/voormedia.png")
      return readAll(tinify.fromStream(input).toStream()).then(function(data) {
        assert.isTrue(data.equals(output))
        assert.equal(uploads.length, 1)
        assert.isTrue(uploads[0].body.equals(original))
        assert.equal(uploads[0].headers["transfer-encoding"], "chunked")
        assert.isUndefined(uploads[0].headers["content-length"])
      })
    })

    it("should accept string, buffer and uint8array chunks", function() {
      const uploads = serve("compressed file")
      /* A Uint8Array from another realm is not an instance of this one's. */
      const foreign = require("vm").runInNewContext("new Uint8Array([33])")
      const input = stream.Readable.from(["png ", Buffer.from("fi"), new Uint8Array([108, 101]), foreign])

      return tinify.fromStream(input).toBuffer().then(function(data) {
        assert.equal(Buffer.from(data).toString(), "compressed file")
        assert.equal(uploads[0].body.toString(), "png file!")
      })
    })

    it("should reject when the input emits chunks that are not bytes", function() {
      serve("compressed file")
      /* Iterating a Uint8Array yields numbers, which a request can't write. */
      const input = stream.Readable.from(new Uint8Array([137, 80, 78, 71]))

      return tinify.fromStream(input).toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, TypeError)
        assert.match(err.message, /strings, Buffers or Uint8Arrays/)
        assert.isTrue(input.destroyed)
      })
    })

    it("should not retry a streamed upload", function() {
      routes.set("POST /shrink", function(req) { req.socket.destroy() })

      const input = endlessInput()
      return tinify.fromStream(input).toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ConnectionError)
        assert.equal(requests.length, 1)
        assert.isTrue(input.destroyed)
      })
    })

    it("should reject when the api rejects an upload early", function() {
      routes.set("POST /shrink", function(req, res) {
        req.once("data", function() {
          res.writeHead(415, {"Content-Type": "application/json"})
          res.end('{"error":"Unsupported media type","message":"File type is not supported."}')
        })
      })

      const input = endlessInput()
      return tinify.fromStream(input).toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.equal(err.status, 415)
        assert.isTrue(input.destroyed)
      })
    })

    it("should not hang when the api waits for the upload to end before finishing its error", function() {
      routes.set("POST /shrink", function(req, res) {
        req.once("data", function() {
          res.writeHead(413, {"Content-Type": "application/json"})
          res.write('{"error":"TooLarge",')
        })
        req.on("end", function() {
          res.end('"message":"Oops!"}')
        })
      })

      const input = endlessInput()
      return tinify.fromStream(input).toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.equal(err.status, 413)
        assert.include(err.message, "Oops!")
        assert.isTrue(input.destroyed)
      })
    })

    it("should reject and abort the upload when the input closes early", function() {
      let aborted
      const serverSawAbort = new Promise(function(resolve) { aborted = resolve })
      const input = new stream.PassThrough()
      routes.set("POST /shrink", function(req) {
        req.once("data", function() { input.destroy() })
        req.on("close", function() { aborted(req.complete) })
      })

      input.write("partial png")
      return tinify.fromStream(input).toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.match(err.message, /closed before it ended/)
        return serverSawAbort
      }).then(function(complete) {
        assert.isFalse(complete)
      })
    })

    it("should emit an error when a download is cut off", function() {
      serve("unused")
      routes.set("GET /output/1", function(req, res) {
        res.writeHead(200, {"Content-Length": "1000"})
        res.write("partial")
        setTimeout(function() { req.socket.destroy() }, 20)
      })

      return readAll(tinify.fromBuffer("png file").toStream()).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ConnectionError)
        /* Data may already have been handed out, so no retry. */
        assert.deepEqual(requests, ["POST /shrink", "GET /output/1"])
      })
    })

    it("should retry a download that fails before a response starts", function() {
      serve("compressed file")
      let attempts = 0
      const output = routes.get("GET /output/1")
      routes.set("GET /output/1", function(req, res) {
        attempts += 1
        if (attempts === 1) return req.socket.destroy()
        output(req, res)
      })

      return readAll(tinify.fromBuffer("png file").toStream()).then(function(data) {
        assert.equal(data.toString(), "compressed file")
        assert.equal(attempts, 2)
      })
    })

    it("should stop the download when the consumer destroys the stream", function() {
      serve("unused")
      let closed
      const serverSawClose = new Promise(function(resolve) { closed = resolve })
      routes.set("GET /output/1", function(req, res) {
        res.writeHead(200)
        const timer = setInterval(function() { res.write(Buffer.alloc(16 * 1024)) }, 5)
        res.on("close", function() {
          clearInterval(timer)
          closed(res.writableEnded)
        })
      })

      const out = tinify.fromBuffer("png file").toStream()
      out.on("error", function() {})
      out.once("data", function() { out.destroy() })

      return serverSawClose.then(function(ended) {
        assert.isFalse(ended)
      })
    })
  })

  describe("through a proxy", function() {
    let proxy
    let connects

    beforeEach(function() {
      connects = []
      proxy = http.createServer()
      proxy.on("connect", function(req, clientSocket, head) {
        connects.push({target: req.url, authorization: req.headers["proxy-authorization"]})
        const target = req.url.split(":")
        const upstream = net.connect(Number(target[1]), target[0], function() {
          clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
          if (head.length) upstream.write(head)
          upstream.pipe(clientSocket)
          clientSocket.pipe(upstream)
        })
        upstream.on("error", function() { clientSocket.destroy() })
        clientSocket.on("error", function() { upstream.destroy() })
      })

      return listen(proxy).then(function(port) {
        tinify.proxy = "http://user:pass@127.0.0.1:" + port
        useLocalClient()
      })
    })

    afterEach(function() {
      return proxy.shutdown()
    })

    function assertProxied() {
      assert.isAbove(connects.length, 0)
      connects.forEach(function(connect) {
        assert.equal(connect.target, endpoint.replace("https://", ""))
        assert.equal(connect.authorization, "Basic " + Buffer.from("user:pass").toString("base64"))
      })
    }

    it("should compress from buffer to buffer", function() {
      const uploads = serve("compressed file")

      return tinify.fromBuffer("png file").toBuffer().then(function(data) {
        assert.equal(Buffer.from(data).toString(), "compressed file")
        assert.equal(uploads[0].body.toString(), "png file")
        assertProxied()
      })
    })

    it("should upload a stream and download a stream", function() {
      const original = fs.readFileSync(__dirname + "/examples/voormedia.png")
      const output = crypto.randomBytes(256 * 1024)
      const uploads = serve(output)

      const input = fs.createReadStream(__dirname + "/examples/voormedia.png")
      return readAll(tinify.fromStream(input).toStream()).then(function(data) {
        assert.isTrue(data.equals(output))
        assert.isTrue(uploads[0].body.equals(original))
        assert.equal(uploads[0].headers["transfer-encoding"], "chunked")
        assertProxied()
      })
    })

    it("should reject when the api rejects a streamed upload early", function() {
      routes.set("POST /shrink", function(req, res) {
        req.once("data", function() {
          res.writeHead(415, {"Content-Type": "application/json"})
          res.end('{"error":"Unsupported media type","message":"File type is not supported."}')
        })
      })

      const input = endlessInput()
      return tinify.fromStream(input).toBuffer().then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.isTrue(input.destroyed)
        assertProxied()
      })
    })

    it("should stop the download when the consumer destroys the stream", function() {
      serve("unused")
      let closed
      const serverSawClose = new Promise(function(resolve) { closed = resolve })
      routes.set("GET /output/1", function(req, res) {
        res.writeHead(200)
        const timer = setInterval(function() { res.write(Buffer.alloc(16 * 1024)) }, 5)
        res.on("close", function() {
          clearInterval(timer)
          closed(res.writableEnded)
        })
      })

      const out = tinify.fromBuffer("png file").toStream()
      out.on("error", function() {})
      out.once("data", function() { out.destroy() })

      return serverSawClose.then(function(ended) {
        assert.isFalse(ended)
        assertProxied()
      })
    })
  })
})
