# Core Connector Lib 
[![Git Releases](https://img.shields.io/github/release/mojaloop/ml-reference-connectors.svg?style=flat)](https://github.com/mojaloop/ml-reference-connectors/releases)
[![CircleCI](https://circleci.com/gh/mojaloop/ml-reference-connectors.svg?style=svg)](https://circleci.com/gh/mojaloop/ml-reference-connectors)

The core connector library contains all shared functionality for all core connectors. It significantly decreases the amount of effort needed to develop a core connector and it improves the developer experience.

The goal for connector development is that a developer will only need to implement an interface and provide configuration for connecting to a DFSP or an FXP.

# Installation
Install the core connector lib in your project

```bash
npm install -g @mojaloop/core-connector-lib
```
Installing this lib provides you a command `create-cc` which you can use to create new connectors. 

# Creating a new core connector
After installing the core connector lib, run this command in a directory of your choice to bootstrap a new core connector. 

```bash
create-cc -m dfsp -n mtn-zm-dfsp-cc
```
## CLI Options

- -m : the mode to use when bootstrapping. `dfsp` or `fxp`
- -n : connector name e.g `mtn-zm-dfsp-cc`

After running the command, a folder named via the -n option will be created. In this case `mtn-zm-dfsp-cc`

```bash
cd mtn-zm-dfsp-cc
```
This folder contains a core connector based on the connector lib and is ready for you to use to customize it for a specific DFSP or FXP.

# Developing a Core Connector
To Build a connector using the core-connector-lib, you will need to do the following.
1. Create a type to define the configuration required by the client
2. Implement the `ICbsClient` interface for that specific DFSP or the `IFXPClient` interface for that specific FXP
3. Set environment variables to allow for the connector to pick them through `convict` via a configuration file.
4. Write tests to validate the functionality of the created client
5. Run the connector by calling `coreconnector.start()`

## How to build a core connector !

Create a configuration `type` based on the parameters required to connect the financial institutions API(s) whether it is an FXP or DFSP.

```typescript
export type TBlueBankConfig = {
    BLUE_BANK_URL : string;
    BLUE_BANK_CLIENT_ID: string;
    BLUE_BANK_CLIENT_SECRET: string;
}
```
## DFSP
If you are building a DFSP core connector you need to implement the ICbsClient interface.

```typescript
export interface ICbsClient {
    logger: ILogger;
    getAccountInfo(deps: TGetKycArgs): Promise<Party>;
    getAccountDiscoveryExtensionLists(): TPayeeExtensionListEntry[];
    getQuote(quoteRequest: TQuoteRequest): Promise<TQuoteResponse>;
    reserveFunds(transfer: TtransferRequest): Promise<TtransferResponse>;
    commitReservedFunds(transferUpdate: TtransferPatchNotificationRequest): Promise<void>;
    handleRefund(updateSendMoneyDeps: TCBSUpdateSendMoneyRequest, transferId: string): Promise<void>;
}
```
For an example implementation, please refer to this [file](./examples/dfsp/src/CBSClient.ts).

Each of those method implementations will vary depending on the DFSP or FXP. So it is important that you implement functionality that is custom to the DFSP.

## FXP 
If you are implementing a core connector for an FXP, you will need to implement the IFXPClient interface

```typescript 
export interface IFXPClient {
    logger: ILogger;
    getFxQuote(deps: TFxQuoteRequest): Promise<TFxQuoteResponse>;
    confirmFxTransfer(deps: TConfirmFxTransferRequest): Promise<TConfirmFxTransferResponse>;
    notifyFxTransferState(deps: TNotifyFxTransferStateRequest): Promise<TNotifyFxTransferStateResponse>;
}
```

For an example implementation, please refer to this [file](./examples/fxp/src/FXPClient.ts).

Each of those method implementations will vary depending on the DFSP or FXP. So it is important that you implement functionality that is custom to the DFSP.

## Configuration
Depending on whether you are building a DFSP or an FXP core connector, you need to provide special configuration for each of the 2 cases. 

The core connector lib supports configuration management through a type that you need to create. This type needs to be a schema that represents all the configuration variables that are required by to connect to a Core Banking API of a DFSP or an FXP backend API of an FXP.

Create the type. 

```typescript
export type TBlueBankConfig = {
    BLUE_BANK_URL : string;
    BLUE_BANK_CLIENT_ID: string;
    BLUE_BANK_CLIENT_SECRET: string;
}
```

The library provides an interface for managing configuration in the connector being implemented. The interface takes in 2 required type parameters to allow you to specify custom type configuration for your FXP or DFSP core connector.

Here is the interface and how it is defined.
```typescript
export interface IConnectorConfigSchema<D, F> {
    server: {
        SDK_SERVER_HOST: string;
        CBS_NAME: string;
        SDK_SERVER_PORT: number;
        DFSP_SERVER_HOST: string;
        DFSP_SERVER_PORT: number;
        MODE: "dfsp" | "fxp";
    };
    sdkSchemeAdapter: {
        SDK_BASE_URL: string;
    };
    cbs?: TCBSConfig<D>;
    fxpConfig?: TFxpConfig<F>;
}
```

The two type parameters D and F specify types that contain configuration attributes specific to the DFSP or FXP connector being developed.

This interface is to be implemented to support configuration management. In the example connectors implemented using this lib, the configuration management tool used is `convict`.

For a DFSP, here is an example [file](./examples/abc-ug-dfsp-core-connector/config.ts) that has an implementation of the interface. 

## Starting the service
To start the service, you will need to create an instance of the CoreConnector class and call it's start method.

A factory method `coreConnectorFactory` has been created to be allow creation of the instance.

To understand the required parameters of the factory method, please refer [here](./src/CoreConnector.ts)

```typescript
export type TConnectorDeps<D,F> = {
    config: IConnectorConfigSchema<D,F>;
    cbsClient?: ICbsClient<D>;
    fxpClient?: IFXPClient<F>;
    sdkClient?: ISDKClient;
}

export const coreConnectorFactory = <D,F>(deps: TConnectorDeps<D,F>): CoreConnector<D,F> => {
    return new CoreConnector<D,F>(deps);
};
```

Here is an example usage.

```typescript
'use strict';

import { IHTTPClient, AxiosClientFactory, ILogger, loggerFactory, ICbsClient, coreConnectorFactory } from "@mojaloop/core-connector-lib";
import { dfspConfig, getDFSPConfig } from "./config";
import { MockCBSClient } from "./src/CBSClient";
import { ConnectorError } from "./src/errors";

// DFSP or FXP Type with vars specific to the DFSP or FXP
export type TBlueBankConfig = {
    BLUE_BANK_URL : string;
    BLUE_BANK_CLIENT_ID: string;
    BLUE_BANK_CLIENT_SECRET: string;
}

const httpClient: IHTTPClient = AxiosClientFactory.createAxiosClientInstance();
const logger: ILogger = loggerFactory({context: dfspConfig.server.CBS_NAME});


if(!dfspConfig.cbs){
    throw ConnectorError.cbsConfigUndefined("CBS Config Not defined. Please fix the configuration in config.ts","0",0);
}

const cbsClient: ICbsClient<TBlueBankConfig> = new MockCBSClient<TBlueBankConfig>(dfspConfig.cbs,httpClient,logger);
const coreConnector = coreConnectorFactory<TBlueBankConfig, never>({config: getDFSPConfig(),cbsClient: cbsClient});

// Start Core Connector
coreConnector.start()
```

---

# Operating the connector

## Endpoints every connector exposes

| Path | Purpose | Codes |
|---|---|---|
| `GET /health` | Liveness. The process is up; dependencies are not consulted. | 200 |
| `GET /ready` | Readiness. Dependencies reachable within budget, and not draining. | 200, 503 |
| `GET /metrics` | RED metrics in Prometheus text format. | 200 |

`/ready` reports 503 from the moment `stop()` begins, so an orchestrator ceases
routing payment traffic before the listeners close. Point the liveness probe at
`/health` and the readiness probe at `/ready`; pointing both at `/health`
restores the defect this bifurcation exists to remove.

Dependency probes are cached for five seconds, so the readiness check is not
itself load on the core banking system. Implement the optional
`ICbsClient.healthCheck()` to have the core banking system appear in the report.

## Metrics and statelessness

The metrics registry and the circuit breaker hold process-local counters only.
They carry no transfer, party or session state, so instances remain
interchangeable and a restart loses nothing but telemetry. Labels are the route
template and the downstream host — never a transfer id — so cardinality stays
bounded. Scrape each replica separately, as with any stateless service.

## Correlation

Each request adopts an inbound `traceparent` when it is well formed and mints
one otherwise. The trace context is held in an `AsyncLocalStorage`, attached to
every outbound call as `traceparent` and `x-correlation-id`, and written on every
log line. A failure response carries the `correlationId` and nothing of the
upstream: the detail is in the log against that identifier.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, `verbose`, `debug`, `silly`. An unrecognised value falls back to `info`. |
| `HTTP_TIMEOUT` | `5000` | Per-request timeout against the scheme adapter, ms. |
| `WAIT_TIME` | `250` | Base retry back-off, ms. Exponential with full jitter. |
| `TRANSACTION_EXECUTION_RETRIES` | `3` | Retry attempts beyond the first, for retryable failures only. |
| `MAX_BACKOFF` | `2000` | Back-off ceiling, ms. |
| `MAX_ELAPSED` | `15000` | Total time one request may spend across all attempts, ms. |
| `RETRY_UNSAFE_METHODS` | `false` | Permits retrying `POST`. Leave it off until idempotency keys exist. |
| `MAX_CONCURRENT_REQUESTS` | `0` | Concurrency ceiling on the scheme adapter. Zero disables the bulkhead. |
| `CIRCUIT_BREAKER_FAILURE_THRESHOLD` | `0` | Consecutive failures that open the breaker. Zero disables it. |
| `CIRCUIT_BREAKER_RESET_TIMEOUT` | `30000` | How long the breaker stays open before admitting a probe, ms. |
| `CURRENCY_MODE` | — | `single` or `multiple`. Any other value fails start-up. |
| `MODE` | — | `dfsp` or `fxp`. Any other value fails start-up. |
| `ENFORCE_EXTENSION_LISTS` | `false` | `true` rejects a quote or reserve request whose extensionLists are incomplete. |

Service-level settings are passed to `coreConnectorServiceFactory`:
`drainTimeoutMs` (default 30000), `maxPayloadBytes` (default 1048576),
`serverTimeoutMs` (default 30000) and `handleSignals` (default `true`).

## Shutdown

`SIGTERM` and `SIGINT` fail readiness, drain every server that exists — the FXP
server included — and then exit. Set `handleSignals: false` to install your own.

## Money

Amounts never transit `number`. `Money` in `src/domain/money.ts` parses a decimal
string into an exact `bigint` at a known scale; every comparison in the
validators is exact. The DFSP-facing API accepts trailing zeroes ("150.00") and
normalises to the canonical Mojaloop form ("150") before anything is forwarded.
A negative value, exponent notation, `NaN`, hexadecimal or trailing rubbish is
rejected at the boundary.

## Retries and idempotency

Retries apply to `GET`, `PUT` and `DELETE` by default. `POST /transfers` is not
retried, because repeating it without an idempotency key can initiate a second
payment. Supply deduplication of your own before setting
`RETRY_UNSAFE_METHODS=true`.
