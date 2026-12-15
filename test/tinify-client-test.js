"use strict"

const tinify = require("../lib")
const assert = require("chai").assert
const nock = require("nock")
const semver = require("semver")

const https = require("https")
const stream = require("stream")
const originalHttpsRequest = https.request

/* Replaces https.request. Each call takes the next responder, which gets the
   fake request (a Writable) and a respond(statusCode, chunks) helper. */
function fakeHttps(responders) {
  const calls = []
  https.request = function(options, callback) {
    const request = new stream.Writable({write(chunk, encoding, cb) { setImmediate(cb) }})
    const responder = responders[calls.length]
    calls.push(request)
    function respond(statusCode, body) {
      const response = new stream.Readable({read() {}})
      response.statusCode = statusCode
      response.headers = {}
      response.complete = false
      setImmediate(function() { callback(response) })
      return response
    }
    setImmediate(function() { responder(request, respond) })
    return request
  }
  return calls
}

function wait(ms) {
  return new Promise(function(resolve) { setTimeout(resolve, ms) })
}

describe("Client", function() {
  beforeEach(function() {
    tinify.Client.RETRY_DELAY = 10
    this.subject = new tinify.Client("key")
  })

  afterEach(function() {
    https.request = originalHttpsRequest
    nock.cleanAll()
  })

  describe("request", function() {
    describe("when valid", function() {
      it("should issue request", function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .reply(200, {})

        return this.subject.request("get", "/")
      })

      it("should issue request without body when options are empty", function() {
        const request = nock("https://api.tinify.com")
          .get("/", "")
          .reply(200, {})

        return this.subject.request("get", "/", {})
      })

      it("should issue request without content type when options are empty", function() {
        const request = nock("https://api.tinify.com", {
          badheaders: ["content-type"]
        }).get("/", "")
          .reply(200, {})

        return this.subject.request("get", "/", {})
      })

      it("should issue request with json body", function() {
        const request = nock("https://api.tinify.com", {
          reqheaders: {
            "content-type": "application/json",
            "content-length": "17",
          }
        }).get("/", {hello: "world"})
          .reply(200, {})

        return this.subject.request("get", "/", {hello: "world"})
      })

      it("should issue request with user agent", function() {
        const request = nock("https://api.tinify.com", {
          reqheaders: {"user-agent": tinify.Client.USER_AGENT}
        }).get("/")
          .reply(200, {})

        return this.subject.request("get", "/")
      })

      it("should update compression count", function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .reply(200, {}, {"Compression-Count": "12"})

        return this.subject.request("get", "/").then(function() {
          assert.equal(tinify.compressionCount, 12)
        })
      })

      describe("with app id", function() {
        beforeEach(function() {
          this.subject = new tinify.Client("key", "TestApp/0.1")
        })

        it("should issue request with user agent", function() {
          const request = nock("https://api.tinify.com", {
            reqheaders: {"user-agent": tinify.Client.USER_AGENT + " TestApp/0.1"}
          }).get("/")
            .reply(200, {})

          return this.subject.request("get", "/")
        })
      })

      describe("with proxy", function() {
        beforeEach(function() {
          this.subject = new tinify.Client("key", null, "http://user:pass@localhost:8080")
        })

        it("should issue request with proxy authorization", function() {
          /* TODO: Nock does not support mocking agents? We're not actually
             testing anything here. */
          const request = nock("https://api.tinify.com").get("/")
            .reply(200, {})

          return this.subject.request("get", "/")
        })
      })
    })

    /* TODO: Test timeout/socket errors? */

    describe("with unexpected error once", function() {
      let response

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .replyWithError("some error")

          .get("/")
          .reply(200, {})

        return this.subject.request("get", "/").then(res => response = res)
      })

      it("should return response", function() {
        assert.equal(response.body, "{}")
      })
    })

    describe("with unexpected error repeatedly", function() {
      let error

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/").times(2)
          .replyWithError("some error")

        return this.subject.request("get", "/").catch(function(err) {
          error = err
        })
      })

      it("should pass error", function() {
        assert.instanceOf(error, tinify.ConnectionError)
      })

      it("should pass error with message", function() {
        assert.equal(error.message, "Error while connecting: some error")
      })

      it("should pass error with stack", function() {
        assert.match(error.stack, /at( new)? ConnectionError/)
      })
    })

    describe("with server error once", function() {
      let response

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .reply(584, '{"error":"InternalServerError","message":"Oops!"}')

          .get("/")
          .reply(200, {})

        return this.subject.request("get", "/").then(res => response = res)
      })

      it("should return response", function() {
        assert.equal(response.body, "{}")
      })
    })

    describe("with server error repeatedly", function() {
      let error

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/").times(2)
          .reply(584, '{"error":"InternalServerError","message":"Oops!"}')

        return this.subject.request("get", "/").catch(function(err) {
          error = err
        })
      })

      it("should pass server error", function() {
        assert.instanceOf(error, tinify.ServerError)
      })

      it("should pass error with message", function() {
        assert.equal(error.message, "Oops! (HTTP 584/InternalServerError)")
      })

      it("should pass error with stack", function() {
        assert.match(error.stack, /at( new)? ServerError/)
      })
    })

    describe("with bad server response once", function() {
      let response

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .reply(543, '<!-- this is not json -->')

          .get("/")
          .reply(200, {})

        return this.subject.request("get", "/").then(res => response = res)
      })

      it("should return response", function() {
        assert.equal(response.body, "{}")
      })
    })

    describe("with bad server response repeatedly", function() {
      let error

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/").times(2)
          .reply(543, '<!-- this is not json -->')

        return this.subject.request("get", "/").catch(function(err) {
          error = err
        })
      })

      it("should pass server error", function() {
        assert.instanceOf(error, tinify.ServerError)
      })

      it("should pass error with message", function() {
        if (semver.gte(process.versions.node, "20.0.0")) {
          assert.equal(error.message, "Error while parsing response: Unexpected token '<', \"<!-- this \"... is not valid JSON (HTTP 543/ParseError)")
        } else if (semver.gte(process.versions.node, "6.0.0")) {
          assert.equal(error.message, "Error while parsing response: Unexpected token < in JSON at position 0 (HTTP 543/ParseError)")
        } else {
          assert.equal(error.message, "Error while parsing response: Unexpected token < (HTTP 543/ParseError)")
        }
      });

      it("should pass error with stack", function() {
        assert.match(error.stack, /at( new)? ServerError/)
      })
    })

    describe("with client error", function() {
      let error

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .reply(492, '{"error":"BadRequest","message":"Oops!"}')

        return this.subject.request("get", "/").catch(function(err) {
          error = err
        })
      })

      it("should pass client error", function() {
        assert.instanceOf(error, tinify.ClientError)
      })

      it("should pass error with message", function() {
        assert.equal(error.message, "Oops! (HTTP 492/BadRequest)")
      })

      it("should pass error with stack", function() {
        assert.match(error.stack, /at( new)? ClientError/)
      })
    })

    describe("with bad credentials", function() {
      let error

      beforeEach(function() {
        const request = nock("https://api.tinify.com")
          .get("/")
          .reply(401, '{"error":"Unauthorized","message":"Oops!"}')

        return this.subject.request("get", "/").catch(function(err) {
          error = err
        })
      })

      it("should pass account error", function() {
        assert.instanceOf(error, tinify.AccountError)
      })

      it("should pass error with message", function() {
        assert.equal(error.message, "Oops! (HTTP 401/Unauthorized)")
      })

      it("should pass error with stack", function() {
        assert.match(error.stack, /at( new)? AccountError/)
      })
    })
  })

  describe("request with interrupted response", function() {
    it("should retry when connection drops while reading body", function() {
      const calls = fakeHttps([
        function(request, respond) {
          const response = respond(200)
          response.push("partial")
          setImmediate(function() {
            response.destroy(new Error("socket hang up"))
            request.emit("error", new Error("socket hang up"))
          })
        },
        function(request, respond) {
          const response = respond(200)
          response.push("ok")
          response.push(null)
        },
      ])

      return this.subject.request("get", "/").then(function(res) {
        assert.equal(res.body.toString(), "ok")
        return wait(50)
      }).then(function() {
        assert.equal(calls.length, 2)
      })
    })

    it("should retry when response was aborted before listeners attach", function() {
      fakeHttps([
        function(request, respond) {
          /* The 'aborted' event has already fired by the time anyone listens. */
          const response = respond(200)
          response.aborted = true
        },
        function(request, respond) {
          const response = respond(200)
          response.push("ok")
          response.push(null)
        },
      ])

      return this.subject.request("get", "/").then(function(res) {
        assert.equal(res.body.toString(), "ok")
      })
    })

    it("should retry when response is aborted without error", function() {
      fakeHttps([
        function(request, respond) {
          const response = respond(200)
          response.push("partial")
          setImmediate(function() {
            response.emit("aborted")
            response.emit("close")
          })
        },
        function(request, respond) {
          const response = respond(200)
          response.push("ok")
          response.push(null)
        },
      ])

      return this.subject.request("get", "/").then(function(res) {
        assert.equal(res.body.toString(), "ok")
      })
    })
  })

  describe("request with odd error bodies", function() {
    it("should pass server error when error body is json null", function() {
      nock("https://api.tinify.com")
        .get("/").times(2)
        .reply(502, "null")

      return this.subject.request("get", "/").then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ServerError)
      })
    })

    it("should pass server error when error fields can't be shown as text", function() {
      nock("https://api.tinify.com")
        .get("/").times(2)
        .reply(502, '{"error":{"toString":null},"message":{"toString":null}}')

      return this.subject.request("get", "/").then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ServerError)
        assert.equal(err.status, 502)
        assert.isTrue(nock.isDone())
      })
    })
  })

  describe("requestStream with cancellation", function() {
    it("should not retry once cancelled", function() {
      nock("https://api.tinify.com")
        .get("/some/location")
        .reply(584, '{"error":"InternalServerError","message":"Oops!"}')
        .get("/some/location")
        .reply(200, "ok")

      /* Cancelled before the failure is handled: no retry is scheduled. */
      let checks = 0
      const promise = this.subject.requestStream("get", "/some/location", undefined, function() {
        checks += 1
        return true
      })

      return promise.then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ServerError)
        assert.equal(checks, 1)
        assert.equal(nock.pendingMocks().length, 1)
      })
    })

    it("should not retry when cancelled during the retry delay", function() {
      nock("https://api.tinify.com")
        .get("/some/location")
        .reply(584, '{"error":"InternalServerError","message":"Oops!"}')
        .get("/some/location")
        .reply(200, "ok")

      /* Not cancelled when the retry is scheduled, cancelled when it fires. */
      let checks = 0
      const promise = this.subject.requestStream("get", "/some/location", undefined, function() {
        checks += 1
        return checks > 1
      })

      return promise.then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ServerError)
        assert.equal(checks, 2)
        assert.equal(nock.pendingMocks().length, 1)
      })
    })
  })

  describe("request with special bodies", function() {
    it("should send content length in bytes", function() {
      nock("https://api.tinify.com", {
        reqheaders: {"content-length": "18"}
      }).post("/", {hello: "wörld"})
        .reply(200, {})

      return this.subject.request("post", "/", {hello: "wörld"})
    })

    it("should send uint8array as raw bytes", function() {
      nock("https://api.tinify.com", {badheaders: ["content-type"]})
        .post("/shrink", "png file")
        .reply(201, {})

      return this.subject.request("post", "/shrink", new Uint8Array(Buffer.from("png file")))
    })
  })

  describe("request with stream body", function() {
    const Readable = require("stream").Readable

    function body() {
      return Readable.from([Buffer.from("png "), Buffer.from("file")])
    }

    it("should pipe stream as body", function() {
      nock("https://api.tinify.com")
        .post("/shrink", "png file")
        .reply(201, {}, {"Compression-Count": "13"})

      return this.subject.request("post", "/shrink", body()).then(function() {
        assert.equal(tinify.compressionCount, 13)
      })
    })

    it("should not set content length", function() {
      nock("https://api.tinify.com", {badheaders: ["content-length", "content-type"]})
        .post("/shrink", "png file")
        .reply(201, {})

      return this.subject.request("post", "/shrink", body())
    })

    it("should not retry on server error", function() {
      nock("https://api.tinify.com")
        .post("/shrink")
        .reply(584, '{"error":"InternalServerError","message":"Oops!"}')
        .post("/shrink")
        .reply(201, {})

      return this.subject.request("post", "/shrink", body()).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ServerError)
        assert.equal(nock.pendingMocks().length, 1)
      })
    })

    it("should not retry on connection error", function() {
      nock("https://api.tinify.com")
        .post("/shrink")
        .replyWithError("some error")
        .post("/shrink")
        .reply(201, {})

      return this.subject.request("post", "/shrink", body()).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ConnectionError)
        assert.equal(nock.pendingMocks().length, 1)
      })
    })

    it("should reject when input stream closes before it ends", function() {
      fakeHttps([function() { /* Never responds. */ }])

      const input = new stream.PassThrough()
      input.write("partial png")
      setImmediate(function() { input.destroy() })

      return this.subject.request("post", "/shrink", input).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.match(err.message, /closed before it ended/)
      })
    })

    it("should reject when input stream errors", function() {
      nock("https://api.tinify.com")
        .post("/shrink")
        .delay(100)
        .reply(201, {})

      const broken = new Readable({
        read() { this.destroy(new Error("disk on fire")) }
      })

      return this.subject.request("post", "/shrink", broken).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.notInstanceOf(err, tinify.ConnectionError)
        assert.equal(err.message, "disk on fire")
      })
    })

    function endlessInput() {
      const input = new Readable({
        read() { input.reads += 1; setImmediate(() => this.push(Buffer.alloc(1024))) }
      })
      input.reads = 0
      return input
    }

    it("should stop uploading when the api rejects early", function() {
      const calls = fakeHttps([function(request, respond) {
        const response = respond(401)
        response.push('{"error":"Unauthorized","message":"Oops!"}')
        response.push(null)
      }])

      const input = endlessInput()
      return this.subject.request("post", "/shrink", input).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.AccountError)
        /* A paused stream still buffers up to its highWaterMark; after that,
           reads must stop. */
        let readsAfterSettling
        return wait(50).then(function() {
          assert.isTrue(calls[0].destroyed, "request should be destroyed")
          readsAfterSettling = input.reads
          return wait(50)
        }).then(function() {
          assert.equal(input.reads, readsAfterSettling, "input should no longer be read")
        })
      }).then(function() {
        input.destroy()
      }, function(err) {
        input.destroy()
        throw err
      })
    })

    it("should destroy input stream when the api rejects", function() {
      fakeHttps([function(request, respond) {
        const response = respond(429)
        response.push('{"error":"TooManyRequests","message":"Oops!"}')
        response.push(null)
      }])

      const input = endlessInput()
      return this.subject.request("post", "/shrink", input).then(function() {
        input.destroy()
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.AccountError)
        assert.isTrue(input.destroyed)
      })
    })

    it("should end the request when the api rejects", function() {
      /* Otherwise a server that waits for the end of the upload before it
         finishes its error response would wait forever. */
      let endedBeforeDestroy = false
      const calls = fakeHttps([function(request, respond) {
        const destroy = request.destroy
        request.destroy = function() {
          endedBeforeDestroy = request.writableEnded
          return destroy.apply(this, arguments)
        }
        const response = respond(413)
        response.push('{"error":"TooLarge","message":"Oops!"}')
        response.push(null)
      }])

      const input = endlessInput()
      return this.subject.request("post", "/shrink", input).then(function() {
        input.destroy()
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.equal(calls.length, 1)
        assert.isTrue(endedBeforeDestroy)
      })
    })

    it("should handle legacy streams without unpipe or destroy", function() {
      fakeHttps([function(request, respond) {
        const response = respond(401)
        response.push('{"error":"Unauthorized","message":"Oops!"}')
        response.push(null)
      }])

      const legacy = new stream.Stream()
      legacy.readable = true
      setImmediate(function() {
        legacy.emit("data", Buffer.from("png file"))
        legacy.emit("end")
      })

      return this.subject.request("post", "/shrink", legacy).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.AccountError)
      })
    })

    it("should destroy input stream on connection error", function() {
      fakeHttps([function(request) {
        request.emit("error", new Error("ECONNREFUSED"))
      }])

      const input = endlessInput()
      return this.subject.request("post", "/shrink", input).then(function() {
        input.destroy()
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ConnectionError)
        assert.isTrue(input.destroyed)
      })
    })

    it("should report api error when connection breaks after error response", function() {
      fakeHttps([function(request, respond) {
        const response = respond(401)
        setImmediate(function() {
          request.emit("error", new Error("write EPIPE"))
          setImmediate(function() {
            response.push('{"error":"Unauthorized","message":"Oops!"}')
            response.push(null)
          })
        })
      }])

      const input = endlessInput()
      return this.subject.request("post", "/shrink", input).then(function() {
        input.destroy()
        assert.fail("should reject")
      }, function(err) {
        input.destroy()
        assert.instanceOf(err, tinify.AccountError)
      })
    })

    it("should pass client error", function() {
      nock("https://api.tinify.com")
        .post("/shrink")
        .reply(415, '{"error":"Unsupported","message":"Oops!"}')

      return this.subject.request("post", "/shrink", body()).then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
      })
    })
  })

  describe("requestStream", function() {
    function collect(response) {
      return new Promise(function(resolve, reject) {
        const chunks = []
        response.on("data", function(chunk) { chunks.push(chunk) })
        response.on("end", function() { resolve(Buffer.concat(chunks).toString()) })
        response.on("error", reject)
      })
    }

    it("should resolve with unconsumed response", function() {
      nock("https://api.tinify.com")
        .get("/some/location")
        .reply(200, "compressed file", {"Compression-Count": "7"})

      return this.subject.requestStream("get", "/some/location").then(function(response) {
        assert.equal(tinify.compressionCount, 7)
        return collect(response)
      }).then(function(body) {
        assert.equal(body, "compressed file")
      })
    })

    it("should send json body", function() {
      nock("https://api.tinify.com")
        .post("/some/location", {resize: {width: 100}})
        .reply(200, "x")

      return this.subject.requestStream("post", "/some/location", {resize: {width: 100}}).then(collect).then(function(body) {
        assert.equal(body, "x")
      })
    })

    it("should retry once on server error", function() {
      nock("https://api.tinify.com")
        .get("/some/location")
        .reply(584, '{"error":"InternalServerError","message":"Oops!"}')
        .get("/some/location")
        .reply(200, "ok")

      return this.subject.requestStream("get", "/some/location").then(collect).then(function(body) {
        assert.equal(body, "ok")
      })
    })

    it("should reject after retries on server error", function() {
      nock("https://api.tinify.com")
        .get("/some/location").times(2)
        .reply(584, '{"error":"InternalServerError","message":"Oops!"}')

      return this.subject.requestStream("get", "/some/location").then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ServerError)
        assert.equal(err.message, "Oops! (HTTP 584/InternalServerError)")
      })
    })

    it("should retry once on connection error", function() {
      nock("https://api.tinify.com")
        .get("/some/location")
        .replyWithError("some error")
        .get("/some/location")
        .reply(200, "ok")

      return this.subject.requestStream("get", "/some/location").then(collect).then(function(body) {
        assert.equal(body, "ok")
      })
    })

    it("should reject with client error", function() {
      nock("https://api.tinify.com")
        .get("/some/location")
        .reply(400, '{"error":"BadRequest","message":"Oops!"}')
        .get("/some/location")
        .reply(200, "ok")

      return this.subject.requestStream("get", "/some/location").then(function() {
        assert.fail("should reject")
      }, function(err) {
        assert.instanceOf(err, tinify.ClientError)
        assert.equal(nock.pendingMocks().length, 1)
      })
    })
  })
})
