import * as bodyParser from "body-parser";
import * as http from "http";
import * as crypto from "crypto";
import * as express from "express";
import * as fs from "fs";
import * as https from "https";
import * as t from "io-ts";
import { ResponsePermanentRedirect } from "italia-ts-commons/lib/responses";
import {
  EmailString,
  FiscalCode,
  NonEmptyString
} from "italia-ts-commons/lib/strings";
import passport = require("passport");
import { SamlConfig } from "passport-saml";
import * as redis from "redis";
import {
  AssertionConsumerServiceT,
  IApplicationConfig,
  LogoutT,
  withSpid
} from ".";
import { IServiceProviderConfig } from "./utils/middleware";
import { SamlAttributeT } from "./utils/saml";

const BACKEND_URL = new URL(process.env.SPID_BACKEND_URL || "http://backend:3000");

const notifyBackend = (
  resultToken: string,
  payload: any,
  relayState?: string
): Promise<void> =>
  new Promise((resolve, reject) => {
    const body = JSON.stringify({
      resultToken,
      relayState,
      name: payload.name,
      familyName: payload.familyName,
      fiscalNumber: payload.fiscalNumber
    });

    const req = http.request(
      {
        hostname: BACKEND_URL.hostname,
        port: BACKEND_URL.port || 3000,
        path: "/internal/identity/spid",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          "X-SPID-Internal-Secret":
            process.env.SPID_INTERNAL_SECRET || ""
        }
      },
      res => {
        let responseBody = "";

        res.on("data", chunk => {
          responseBody += chunk;
        });

        res.on("end", () => {
          if (
            res.statusCode &&
            res.statusCode >= 200 &&
            res.statusCode < 300
          ) {
            resolve();
            return;
          }

          reject(
            new Error(
              `Backend returned ${res.statusCode}: ${responseBody}`
            )
          );
        });
      }
    );

    req.on("error", reject);
    req.write(body);
    req.end();
  });

export const SpidUser = t.intersection([
  t.interface({
    // the following values may be set
    // by the calling application:
    // authnContextClassRef: SpidLevel,
    // issuer: Issuer
    getAssertionXml: t.Function
  }),
  t.partial({
    email: EmailString,
    familyName: t.string,
    fiscalNumber: FiscalCode,
    mobilePhone: NonEmptyString,
    name: t.string,
    nameID: t.string,
    nameIDFormat: t.string,
    sessionIndex: t.string
  })
]);

export type SpidUser = t.TypeOf<typeof SpidUser>;

const completeUrl =
  process.env.SPID_COMPLETE_URL ||
  `${process.env.PUBLIC_BASE_URL || "http://localhost:3000"}/identity/spid/complete`;

const appConfig: IApplicationConfig = {
  assertionConsumerServicePath: process.env.ENDPOINT_ACS,
  // errors end like a login without result: the backend sends the user back to the web app
  clientErrorRedirectionUrl: completeUrl,
  clientLoginRedirectionUrl: completeUrl,
  loginPath: process.env.ENDPOINT_LOGIN,
  metadataPath: process.env.ENDPOINT_METADATA,
  sloPath: process.env.ENDPOINT_LOGOUT
};

// IdP di test: fidati solo se la loro variabile e' impostata (vuota = assente)
const testIdpUrls = [
  process.env.SPID_VALIDATOR_URL,
  process.env.SPID_TESTENV_URL
].filter((url): url is string => !!url);

/* tslint:disable:object-literal-sort-keys */
const serviceProviderConfig: IServiceProviderConfig = {
  IDPMetadataUrl:
    "https://registry.spid.gov.it/metadata/idp/spid-entities-idps.xml", // default - contiene tutti gli identity providers di produzione
  // "https://idp.spid.gov.it/metadata", // xml contenente l'identity provider di test governativo
  // "https://www.spid-validator.it/metadata.xml", // spid validator url
  organization: {
    URL: process.env.ORG_URL,
    displayName: process.env.ORG_DISPLAY_NAME,
    name: process.env.ORG_NAME
  },
  contactPersonOther: {
    vatNumber: process.env.CONTACT_PERSON_OTHER_VAT_NUMBER,
    fiscalCode: process.env.CONTACT_PERSON_OTHER_FISCAL_CODE,
    emailAddress: process.env.CONTACT_PERSON_OTHER_EMAIL_ADDRESS,
    telephoneNumber: process.env.CONTACT_PERSON_OTHER_TELEPHONE_NUMBER
  },
  contactPersonBilling: {
    IVAIdPaese: process.env.CONTACT_PERSON_BILLING_IVA_IDPAESE,
    IVAIdCodice: process.env.CONTACT_PERSON_BILLING_IVA_IDCODICE,
    IVADenominazione: process.env.CONTACT_PERSON_BILLING_IVA_DENOMINAZIONE,
    sedeIndirizzo: process.env.CONTACT_PERSON_BILLING_SEDE_INDIRIZZO,
    sedeNumeroCivico: process.env.CONTACT_PERSON_BILLING_SEDE_NUMEROCIVICO,
    sedeCap: process.env.CONTACT_PERSON_BILLING_SEDE_CAP,
    sedeComune: process.env.CONTACT_PERSON_BILLING_SEDE_COMUNE,
    sedeProvincia: process.env.CONTACT_PERSON_BILLING_SEDE_PROVINCIA,
    sedeNazione: process.env.CONTACT_PERSON_BILLING_SEDE_NAZIONE,
    company: process.env.CONTACT_PERSON_BILLING_COMPANY,
    emailAddress: process.env.CONTACT_PERSON_BILLING_EMAIL_ADDRESS,
    telephoneNumber: process.env.CONTACT_PERSON_BILLING_TELEPHONE_NUMBER
  },
  publicCert: fs.readFileSync(process.env.METADATA_PUBLIC_CERT, "utf-8"),
  requiredAttributes: {
    attributes: process.env.SPID_ATTRIBUTES?.split(",").map(
      item => item as SamlAttributeT
    ),
    name: "Required attrs"
  },
  // preproduzione: "https://preproduzione.idserver.servizicie.interno.gov.it/idp/shibboleth?Metadata"
  spidCieUrl: process.env.SPID_CIE_URL,
  spidTestEnvUrl: process.env.SPID_TESTENV_URL,
  spidValidatorUrl: process.env.SPID_VALIDATOR_URL,
  strictResponseValidation: testIdpUrls.reduce<Record<string, boolean>>(
    (acc, url) => ({ ...acc, [url]: true }),
    {}
  )
};
/* tslint:enable:object-literal-sort-keys */

const redisClient = redis.createClient({
  host: process.env.REDIS_HOST || "redis"
});

const samlConfig: SamlConfig = {
  RACComparison: "minimum",
  acceptedClockSkewMs: 0,
  attributeConsumingServiceIndex: "0",
  authnContext: process.env.AUTH_N_CONTEXT,
  callbackUrl: `${process.env.ORG_URL}${process.env.ENDPOINT_ACS}`,
  // decryptionPvk: fs.readFileSync("./certs/key.pem", "utf-8"),
  identifierFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:transient",
  issuer: process.env.ORG_ISSUER,
  logoutCallbackUrl: `${process.env.ORG_URL}/slo`,
  privateCert: fs.readFileSync(process.env.METADATA_PRIVATE_CERT, "utf-8"),
  validateInResponseTo: true
};

const acs: AssertionConsumerServiceT = async (userPayload, relayState) => {
  const resultToken = crypto
    .randomBytes(32)
    .toString("hex");

  await notifyBackend(
    resultToken,
    userPayload,
    relayState
  );
  // solo l'esito: richiesta e risposta SAML contengono il codice fiscale
  // tslint:disable-next-line: no-console
  console.log("SPID: accesso riuscito, esito consegnato al backend");

  return ResponsePermanentRedirect({
    href: `${completeUrl}?result=${resultToken}`
  });
};

const logout: LogoutT = async () =>
  ResponsePermanentRedirect({
    href: `${process.env.ENDPOINT_SUCCESS}?logout`
  });

const app = express();

const serverOptions =
  process.env.USE_HTTPS === "true"
    ? {
      cert: fs.readFileSync(process.env.HTTPS_CRT),
      key: fs.readFileSync(process.env.HTTPS_KEY)
    }
    : {};

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(passport.initialize());

withSpid({
  acs,
  app,
  appConfig,
  logout,
  redisClient,
  samlConfig,
  serviceProviderConfig
})
  .map(({ app: withSpidApp, idpMetadataRefresher }) => {
    withSpidApp.get("/success", (_, res) => {
      // tslint:disable-next-line:no-console
      console.log("example.ts: /success reply with JSON success");
      res.json({
        success: "success"
      });
    });
    withSpidApp.get("/error", (_, res) => {
      // tslint:disable-next-line:no-console
      console.log("example.ts: /error reply with JSON error");
      res.status(500).send({
        error: "error"
      });
    });
    withSpidApp.get("/refresh", async (_, res) => {
      // tslint:disable-next-line:no-console
      console.log(
        "example.ts: /refresh reply with JSON metadataUpdate: completed"
      );
      await idpMetadataRefresher().run();
      res.json({
        metadataUpdate: "completed"
      });
    });
    withSpidApp.use(
      (
        error: Error,
        _: express.Request,
        res: express.Response,
        ___: express.NextFunction
      ) =>
        res.status(505).send({
          error: error.message
        })
    );
    if (process.env.USE_HTTPS === "true") {
      https.createServer(serverOptions, withSpidApp).listen(3000, () => {
        // tslint:disable-next-line:no-console
        console.log("Server ready on 3000 port in HTTPS");
      });
    } else {
      withSpidApp.listen(3000, () => {
        // tslint:disable-next-line:no-console
        console.log("Server ready on 3000 port in HTTP");
      });
    }
  })
  .run()
  // tslint:disable-next-line: no-console
  .catch(e => console.error("Application error: ", e));
