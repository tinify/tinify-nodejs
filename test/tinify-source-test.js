"use strict"

const tinify = require("../lib")
const assert = require("chai").assert
const nock = require("nock")
const tmp = require("tmp")
const fs = require("fs")
const stream = require("stream")

function collect(readable) {
  return new Promise(function(resolve, reject) {
    const chunks = []
    readable.on("data", function(chunk) { chunks.push(chunk) })
    readable.on("end", function() { resolve(Buffer.concat(chunks).toString()) })
    readable.on("error", reject)
  })
}

function pngStream() {
  return stream.Readable.from([Buffer.from("png file")])
}

describe("Source", function() {
  const dummyFile = __dirname + "/examples/dummy.png"

  describe("with invalid api key", function() {
    beforeEach(function() {
      tinify.key = "invalid"

      const request = nock("https://api.tinify.com")
        .post("/shrink")
        .reply(401, {error: "Unauthorized", message: "Credentials are invalid"})
    })

    describe("fromFile", function() {
      it("should pass account error", function() {
        return tinify.Source.fromFile(dummyFile).toBuffer().catch(function(err) {
          assert.instanceOf(err, tinify.AccountError)
        })
      })
    })

    describe("fromBuffer", function() {
      it("should pass account error", function() {
        return tinify.Source.fromBuffer("png file").toBuffer().catch(function(err) {
          assert.instanceOf(err, tinify.AccountError)
        })
      })
    })

    describe("fromUrl", function() {
      it("should pass account error", function() {
        return tinify.Source.fromUrl("http://example.com/test.jpg").toBuffer().catch(function(err) {
          assert.instanceOf(err, tinify.AccountError)
        })
      })
    })

    describe("fromStream", function() {
      it("should pass account error", function() {
        return tinify.Source.fromStream(pngStream()).toBuffer().then(function() {
          assert.fail("should reject")
        }, function(err) {
          assert.instanceOf(err, tinify.AccountError)
        })
      })
    })
  })

  describe("with valid api key", function() {
    before(function() {
      tinify.key = "valid"
    })

    describe("fromFile", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})
      })

      it("should return source", function() {
        const source = tinify.Source.fromFile(dummyFile)
        assert.instanceOf(source, tinify.Source)
      })

      it("should return source with data", function() {
        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")

        const data = tinify.Source.fromFile(dummyFile).toBuffer()
        return data.then(function(data) {
          assert.equal("compressed file", data)
        })
      })
    })

    describe("fromBuffer", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})
      })

      it("should return source", function() {
        const source = tinify.Source.fromBuffer("png file")
        assert.instanceOf(source, tinify.Source)
      })

      it("should return source with data", function() {
        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")

        const data = tinify.Source.fromBuffer("png file").toBuffer()
        return data.then(function(data) {
          assert.equal("compressed file", data)
        })
      })
    })

    describe("fromUrl", function() {
      it("should return source", function() {
        nock("https://api.tinify.com")
          .post("/shrink", '{"source":{"url":"http://example.com/test.jpg"}}')
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        const source = tinify.Source.fromUrl("http://example.com/test.jpg")
        assert.instanceOf(source, tinify.Source)
      })

      it("should return source with data", function() {
        nock("https://api.tinify.com")
          .post("/shrink", '{"source":{"url":"http://example.com/test.jpg"}}')
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")

        const data = tinify.Source.fromUrl("http://example.com/test.jpg").toBuffer()
        return data.then(function(data) {
          assert.equal("compressed file", data)
        })
      })

      it("should pass error if request is not ok", function() {
        nock("https://api.tinify.com")
          .post("/shrink", '{"source":{"url":"file://wrong"}}')
          .reply(400, '{"error":"Source not found","message":"Cannot parse URL"}')

        return tinify.Source.fromUrl("file://wrong").toBuffer().catch(function(err) {
          assert.instanceOf(err, tinify.ClientError)
        })
      })
    })

    describe("result", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")
      })

      it("should return result", function() {
        const result = tinify.Source.fromBuffer("png file").result()
        assert.instanceOf(result, tinify.Result)
      })
    })

    describe("preserve", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .post("/some/location", '{"preserve":["copyright","location"]}')
          .reply(200, "copyrighted file")
      })

      it("should return source", function() {
        const source = tinify.Source.fromBuffer("png file").preserve("copyright", "location")
        assert.instanceOf(source, tinify.Source)
      })

      it("should return source with data", function() {
        const data = tinify.Source.fromBuffer("png file").preserve("copyright", "location").toBuffer()
        return data.then(function(data) {
          assert.equal("copyrighted file", data)
        })
      })

      it("should return source with data for array", function() {
        const data = tinify.Source.fromBuffer("png file").preserve(["copyright", "location"]).toBuffer()
        return data.then(function(data) {
          assert.equal("copyrighted file", data)
        })
      })

      it("should include other options if set", function() {
        nock("https://api.tinify.com")
          .post("/some/location", '{"preserve":["copyright","location"],"resize":{"width":400}}')
          .reply(200, "copyrighted resized file")

        const data = tinify.Source.fromBuffer("png file").resize({width: 400}).preserve("copyright", "location").toBuffer()
        return data.then(function(data) {
          assert.equal("copyrighted resized file", data)
        })
      })
    })

    describe("resize", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .post("/some/location", '{"resize":{"width":400}}')
          .reply(200, "small file")
      })

      it("should return source", function() {
        const source = tinify.Source.fromBuffer("png file").resize({width: 400})
        assert.instanceOf(source, tinify.Source)
      })

      it("should return source with data", function() {
        const data = tinify.Source.fromBuffer("png file").resize({width: 400}).toBuffer()
        return data.then(function(data) {
          assert.equal("small file", data)
        })
      })
    })

    describe("store", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .post("/some/location", '{"store":{"service":"s3"}}')
          .reply(200, {}, {location: "https://bucket.s3.amazonaws.com/example"})
      })

      it("should return result meta", function() {
        const result = tinify.Source.fromBuffer("png file").store({service: "s3"})
        assert.instanceOf(result, tinify.ResultMeta)
      })

      it("should return result meta with location", function() {
        const location = tinify.Source.fromBuffer("png file").store({service: "s3"}).location()
        return location.then(function(location) {
          assert.equal("https://bucket.s3.amazonaws.com/example", location)
        })
      })

      it("should include other options if set", function() {
        nock("https://api.tinify.com")
          .post("/some/location", '{"store":{"service":"s3"},"resize":{"width":400}}')
          .reply(200, {}, {location: "https://bucket.s3.amazonaws.com/resized"})

        const location = tinify.Source.fromBuffer("png file").resize({width: 400}).store({service: "s3"}).location()
        return location.then(function(location) {
          assert.equal("https://bucket.s3.amazonaws.com/resized", location)
        })
      })
    })

    describe("toBuffer", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")
      })

      it("should return image data", function() {
        const data = tinify.Source.fromBuffer("png file").toBuffer()
        return data.then(function(data) {
          assert.equal("compressed file", data)
        })
      })
    })

    describe("toFile", function() {
      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})

        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")
      })

      it("should store image data", function() {
        const file = tmp.fileSync()
        const promise = tinify.Source.fromBuffer("png file").toFile(file.name)
        return promise.then(function() {
          assert.equal("compressed file", fs.readFileSync(file.name))
        })
      })
    })

    describe("fromStream", function() {
      afterEach(function() {
        nock.cleanAll()
      })

      beforeEach(function() {
        nock("https://api.tinify.com")
          .post("/shrink", "png file")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})
      })

      it("should return source", function() {
        const source = tinify.Source.fromStream(pngStream())
        assert.instanceOf(source, tinify.Source)
      })

      it("should throw type error for non node stream", function() {
        assert.throws(function() {
          tinify.Source.fromStream((async function*() { yield "png file" })())
        }, TypeError, /Node.js readable stream/)
      })

      it("should throw type error for writable only stream", function() {
        const writable = new stream.Writable({write(chunk, enc, cb) { cb() }})
        assert.throws(function() {
          tinify.Source.fromStream(writable)
        }, TypeError, /Node.js readable stream/)
        assert.isFalse(writable.destroyed)
      })

      it("should throw type error for duplex with readable side disabled", function() {
        const duplex = new stream.Duplex({
          readable: false,
          read() {},
          write(chunk, enc, cb) { cb() },
        })
        assert.throws(function() {
          tinify.Source.fromStream(duplex)
        }, TypeError)
      })

      it("should throw type error for ended stream", function(done) {
        const input = pngStream()
        input.resume()
        input.on("end", function() {
          assert.throws(function() {
            tinify.Source.fromStream(input)
          }, TypeError, /already ended/)
          done()
        })
      })

      it("should destroy input when no key is set", function() {
        const input = pngStream()
        tinify.key = ""
        try {
          assert.throws(function() {
            tinify.Source.fromStream(input)
          }, tinify.AccountError)
          assert.isTrue(input.destroyed)
        } finally {
          tinify.key = "valid"
        }
      })

      it("should not leave input errors unhandled when no key is set", function() {
        const input = fs.createReadStream("/does/not/exist.png")
        tinify.key = ""
        try {
          assert.throws(function() {
            tinify.Source.fromStream(input)
          }, tinify.AccountError)
        } finally {
          tinify.key = "valid"
        }
        /* The pending open fails later; mocha fails on an unhandled 'error'. */
        return new Promise(function(resolve) { setTimeout(resolve, 50) })
      })

      it("should throw type error for destroyed stream", function() {
        const input = pngStream()
        input.destroy()
        assert.throws(function() {
          tinify.Source.fromStream(input)
        }, TypeError, /destroyed/)
      })

      it("should return source with data", function() {
        nock("https://api.tinify.com")
          .get("/some/location")
          .reply(200, "compressed file")

        return tinify.Source.fromStream(pngStream()).toBuffer().then(function(data) {
          assert.equal("compressed file", data)
        })
      })
    })

    describe("toStream", function() {
      let originalRequestStream

      /* Captures the HTTP responses the source streams from. */
      function captureResponses() {
        const client = tinify.client
        const responses = []
        originalRequestStream = client.requestStream
        client.requestStream = function(method, path) {
          return originalRequestStream.apply(this, arguments).then(function(res) {
            /* Only record downloads, not the upload to /shrink. */
            if (path !== "/shrink") responses.push(res)
            return res
          })
        }
        return responses
      }

      afterEach(function() {
        if (originalRequestStream) {
          tinify.client.requestStream = originalRequestStream
          originalRequestStream = undefined
        }
        nock.cleanAll()
      })

      describe("after successful upload", function() {
        beforeEach(function() {
          nock("https://api.tinify.com")
            .post("/shrink")
            .reply(201, {}, {location: "https://api.tinify.com/some/location"})
        })

        it("should return readable", function() {
          nock("https://api.tinify.com")
            .get("/some/location")
            .reply(200, "compressed file")

          const out = tinify.Source.fromBuffer("png file").toStream()
          assert.instanceOf(out, stream.Readable)
          return collect(out)
        })

        it("should stream compressed data", function() {
          nock("https://api.tinify.com")
            .get("/some/location")
            .reply(200, "compressed file")

          return collect(tinify.Source.fromBuffer("png file").toStream()).then(function(data) {
            assert.equal(data, "compressed file")
          })
        })

        it("should post commands", function() {
          nock("https://api.tinify.com")
            .post("/some/location", {resize: {width: 400}})
            .reply(200, "small file")

          return collect(tinify.Source.fromBuffer("png file").resize({width: 400}).toStream()).then(function(data) {
            assert.equal(data, "small file")
          })
        })

        it("should emit tinify error", function() {
          nock("https://api.tinify.com")
            .get("/some/location")
            .reply(400, '{"error":"BadRequest","message":"Oops!"}')

          return collect(tinify.Source.fromBuffer("png file").toStream()).then(function() {
            assert.fail("should error")
          }, function(err) {
            assert.instanceOf(err, tinify.ClientError)
          })
        })

        it("should stream end-to-end from stream to stream", function() {
          nock("https://api.tinify.com")
            .get("/some/location")
            .reply(200, "compressed file")

          return collect(tinify.Source.fromStream(pngStream()).toStream()).then(function(data) {
            assert.equal(data, "compressed file")
          })
        })

        it("should destroy response when consumer destroys stream", function(done) {
          nock("https://api.tinify.com")
            .get("/some/location")
            .reply(200, function() {
              const body = new stream.Readable({read() {}})
              body.push("compressed ")
              return body
            })

          const responses = captureResponses()
          const out = tinify.Source.fromBuffer("png file").toStream()
          out.on("error", function() {})
          out.once("data", function() {
            out.destroy()
          })
          out.on("close", function() {
            setImmediate(function() {
              assert.isTrue(responses[0].destroyed)
              done()
            })
          })
        })

        it("should destroy fully received but unread response", function(done) {
          nock("https://api.tinify.com")
            .get("/some/location")
            .reply(200, function() {
              const chunks = []
              for (let i = 0; i < 64; i++) chunks.push(Buffer.alloc(8 * 1024))
              return stream.Readable.from(chunks)
            })

          const responses = captureResponses()
          const out = tinify.Source.fromBuffer("png file").toStream()
          out.on("error", function(err) {
            clearInterval(check)
            done(err)
          })

          const check = setInterval(function() {
            const res = responses[0]
            if (!res || !res.complete) return
            clearInterval(check)
            assert.isFalse(res.readableEnded)
            out.destroy()
            setImmediate(function() {
              assert.isTrue(res.destroyed)
              done()
            })
          }, 5)
        })
      })

      it("should not retry download after consumer destroys stream", function() {
        const retryDelay = tinify.Client.RETRY_DELAY
        this.restore = function() { tinify.Client.RETRY_DELAY = retryDelay }
        tinify.Client.RETRY_DELAY = 50
        let out
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})
        nock("https://api.tinify.com")
          .post("/some/location")
          .reply(503, function() {
            setImmediate(function() { out.destroy() })
            return '{"error":"ServiceUnavailable","message":"Oops!"}'
          })
          .post("/some/location")
          .reply(200, "small file")

        out = tinify.Source.fromBuffer("png file").resize({width: 100}).toStream()
        out.on("error", function() {})

        const restore = this.restore
        return new Promise(function(resolve) { setTimeout(resolve, 150) }).then(function() {
          restore()
          assert.equal(nock.pendingMocks().length, 1)
        }, function(err) {
          restore()
          throw err
        })
      })

      it("should not download when consumer destroys stream before upload finishes", function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .delay(30)
          .reply(201, {}, {location: "https://api.tinify.com/some/location"})
        nock("https://api.tinify.com")
          .post("/some/location")
          .reply(200, "small file")

        const out = tinify.Source.fromBuffer("png file").resize({width: 100}).toStream()
        out.on("error", function() {})
        out.destroy()

        return new Promise(function(resolve) { setTimeout(resolve, 100) }).then(function() {
          assert.equal(nock.pendingMocks().length, 1)
        })
      })

      it("should emit upload error", function() {
        nock("https://api.tinify.com")
          .post("/shrink")
          .reply(401, '{"error":"Unauthorized","message":"Credentials are invalid"}')

        return collect(tinify.Source.fromBuffer("png file").toStream()).then(function() {
          assert.fail("should error")
        }, function(err) {
          assert.instanceOf(err, tinify.AccountError)
        })
      })
    })
  })
})
