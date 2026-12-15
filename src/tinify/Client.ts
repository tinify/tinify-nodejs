import {IncomingMessage, IncomingHttpHeaders} from "http"
import * as https from "https"
import * as url from "url"
import * as fs from "fs"
import {Readable, Transform} from "stream"
import {types} from "util"
import { HttpsProxyAgent } from 'https-proxy-agent';

import {version} from "../../package.json"
import tinify from "../tinify"

interface ClientOptions extends https.RequestOptions {
  rejectUnauthorized: boolean
  auth: string
  agent?: HttpsProxyAgent<string>
}

/** @internal */
export interface ClientResponse {
  headers: IncomingHttpHeaders
  body: Buffer
}

/** @internal */
export type RequestBody = string | Uint8Array | Readable | object

/** @internal */
/* Duck-typed so legacy and third-party streams are accepted too. Writable
   streams also have pipe() and on(), so require read() or, for legacy
   streams, the readable flag. */
export function isReadable(body: unknown): body is Readable {
  return typeof body === "object" && body !== null &&
    typeof (body as any).pipe === "function" &&
    typeof (body as any).on === "function" &&
    (typeof (body as any).read === "function" || (body as any).readable === true)
}

/** @internal */
/* Like stream.pipeline: detach and destroy the input, tolerating legacy
   streams that lack unpipe() or destroy(). */
export function releaseStream(stream: Readable, destination?: NodeJS.WritableStream): void {
  if (destination && typeof stream.unpipe === "function") stream.unpipe(destination)
  /* A destroyed stream can still report an error (e.g. a file that fails to
     open); nobody else may be listening for it. */
  stream.on("error", () => {})
  if (typeof stream.destroy === "function") stream.destroy()
}

/** @internal */
/* Passes byte chunks through and fails on anything else. A stream may emit
   any value (e.g. Readable.from(uint8Array) emits numbers), and writing one
   to a request throws where nothing can catch it. */
function byteChunks(): Transform {
  return new Transform({
    writableObjectMode: true,
    transform(chunk, _encoding, callback) {
      if (typeof chunk === "string" || types.isUint8Array(chunk)) {
        callback(null, chunk)
      } else {
        callback(new TypeError("fromStream expects a stream of strings, Buffers or Uint8Arrays"))
      }
    },
  })
}

/** @internal */
/* Reports a response that fails or is cut off before it ends. Older Node
   versions only emit 'aborted' when the connection drops. */
export function onResponseFailure(response: IncomingMessage, handler: (err: Error) => void): void {
  /* The response may have been cut off before this listener was attached. */
  if (response.aborted || (response.destroyed && !response.complete)) {
    return handler(new tinify.ConnectionError("Error while reading response: aborted"))
  }
  response.on("error", (err: Error) => {
    handler(new tinify.ConnectionError(`Error while reading response: ${err.message}`))
  })
  response.on("aborted", () => {
    handler(new tinify.ConnectionError("Error while reading response: aborted"))
  })
}

export default class Client {
  /** @internal */
  private static API_ENDPOINT = "https://api.tinify.com"

  /** @internal */
  private static RETRY_COUNT = 1

  /** @internal */
  private static RETRY_DELAY = 500

  /** @internal */
  private static USER_AGENT = `Tinify/${version} Node/${process.versions.node} (${process.platform})`

  /** @internal */
  userAgent: string

  /** @internal */
  defaultOptions: ClientOptions

  /** @internal */
  constructor(key: string, appIdentifier?: string, proxy?: string) {
    const klass = (this.constructor as typeof Client)

    this.userAgent = [klass.USER_AGENT, appIdentifier].filter(Boolean).join(" ")

    this.defaultOptions = {
      rejectUnauthorized: true,
      auth: `api:${key}`,
    }

    if (proxy) {
      if (!url.parse(proxy).hostname) {
        throw new tinify.ConnectionError("Invalid proxy");
      }

      /* Note: although keepAlive is enabled, the proxy agent reconnects to the
         proxy server each time. This makes proxied requests slow. There
         seems to be no proxy tunneling agent that reuses TLS connections. */
      this.defaultOptions.agent = new HttpsProxyAgent(proxy, {
        "keepAlive": true,
      })
    }
  }

  /** @internal */
  request(method: string, path: string, body?: RequestBody): Promise<ClientResponse> {
    /* Buffered requests retry as a whole, including reading the body, so a
       connection that drops mid-response is retried transparently. */
    return this.withRetries(body, () => {
      return this.attempt(method, path, body).then(response => {
        return readBody(response).then(data => ({headers: response.headers, body: data}))
      })
    })
  }

  /** @internal */
  /* Resolves with the unconsumed response once a 2xx status arrives. Retries
     only happen before that, so no data has been handed out yet. */
  requestStream(method: string, path: string, body?: RequestBody, isCancelled?: () => boolean): Promise<IncomingMessage> {
    return this.withRetries(body, () => this.attempt(method, path, body), isCancelled)
  }

  /** @internal */
  private withRetries<T>(body: unknown, fn: () => Promise<T>, isCancelled?: () => boolean): Promise<T> {
    const klass = (this.constructor as typeof Client)

    /* A stream can only be consumed once, so streamed bodies are never retried. */
    let retries = isReadable(body) ? 0 : klass.RETRY_COUNT

    const run = (): Promise<T> => fn().catch(err => {
      const cancelled = () => isCancelled !== undefined && isCancelled()
      if (retries > 0 && isRetryable(err) && !cancelled()) {
        retries -= 1
        return new Promise<void>(resolve => setTimeout(resolve, klass.RETRY_DELAY)).then(() => {
          /* The caller may have given up during the delay. */
          if (cancelled()) throw err
          return run()
        })
      }
      throw err
    })

    return run()
  }

  /** @internal */
  /* A single HTTP exchange. Settles exactly once. */
  private attempt(method: string, path: string, body?: RequestBody): Promise<IncomingMessage> {
    const klass = (this.constructor as typeof Client)
    const options: https.RequestOptions = url.parse(url.resolve(klass.API_ENDPOINT, path))

    options.method = method
    options.headers = {}
    Object.assign(options, this.defaultOptions)

    options.headers["User-Agent"] = this.userAgent

    const stream = isReadable(body) ? body : undefined
    /* A streamed body reaches the request through this check. */
    const upload = stream ? byteChunks() : undefined

    if (!stream && typeof body === "object" && !ArrayBuffer.isView(body)) {
      if (Object.keys(body).length) {
        /* Encode as JSON. */
        body = JSON.stringify(body)
        options.headers["Content-Type"] = "application/json"
        options.headers["Content-Length"] = Buffer.byteLength(body as string)
      } else {
        /* No options, send without body. */
        body = undefined
      }
    }

    return new Promise((resolve, reject) => {
      let settled = false
      let responded = false

      const request = https.request(options, (response: IncomingMessage) => {
        responded = true

        const count = response.headers["compression-count"]
        if (count) {
          tinify.compressionCount = parseInt(count as string, 10)
        }

        if (response.statusCode && response.statusCode >= 200 && response.statusCode <= 299) {
          settled = true
          return resolve(response)
        }

        /* The API rejected the request; stop sending the rest of a stream.
           End the request, since unpipe() also removes the handler that
           would, and a server may wait for it before finishing its reply. */
        if (stream && upload) {
          if (typeof stream.unpipe === "function") stream.unpipe(upload)
          upload.unpipe(request)
          request.end()
        }

        readBody(response).then(data => {
          let details
          try {
            details = JSON.parse(data.toString())
          } catch(err) {
            details = {
              message: `Error while parsing response: ${(err as any).message}`,
              error: "ParseError",
            }
          }

          if (!details || typeof details !== "object") details = {}

          let error
          try {
            error = tinify.Error.create(details.message, details.error, response.statusCode)
          } catch(err) {
            /* The fields can't be shown as text; keep the status, so that a
               server error is still retried. */
            error = tinify.Error.create("Error while parsing response: unexpected error format", "ParseError", response.statusCode)
          }
          fail(error)
        }, fail)
      })

      const fail = (err: Error) => {
        if (settled) return
        settled = true
        if (stream && upload) {
          /* Like stream.pipeline, release the input so it doesn't leak, and
             abort the upload. */
          releaseStream(stream, upload)
          upload.destroy()
          request.destroy()
        }
        reject(err)
      }

      request.on("error", err => {
        /* Once a response has arrived, it decides the outcome. */
        if (responded) return
        fail(new tinify.ConnectionError(`Error while connecting: ${err.message}`))
      })

      if (stream && upload) {
        const failUpload = (err: Error) => {
          if (responded) return
          fail(err)
        }
        stream.on("error", failUpload)
        upload.on("error", failUpload)
        /* A stream destroyed without an error emits neither 'error' nor
           'end', and pipe() would leave the request open forever. */
        let ended = false
        stream.on("end", () => { ended = true })
        stream.on("close", () => {
          if (ended || responded) return
          fail(new tinify.ClientError("Input stream closed before it ended"))
        })
        stream.pipe(upload).pipe(request)
      } else {
        request.end(body)
      }
    })
  }
}

/** @internal */
function isRetryable(err: any): boolean {
  return err instanceof tinify.ConnectionError || (err && err.status >= 500)
}

/** @internal */
function readBody(response: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    response.on("data", (chunk: Buffer) => {
      chunks.push(chunk)
    })

    response.on("end", () => {
      resolve(Buffer.concat(chunks))
    })

    onResponseFailure(response, reject)
  })
}
