FROM circleci/node:10.14.2 as builder

WORKDIR /home/circleci

COPY src src
COPY package.json package.json
COPY tsconfig.json tsconfig.json
COPY yarn.lock yarn.lock

RUN yarn install && yarn build

FROM node:10.14.2-alpine
LABEL maintainer="https://developers.italia.it"

WORKDIR /usr/src/app

# openssl serve a entrypoint.sh, che genera il certificato dell'SP al primo avvio; su-exec per lasciare root.
RUN apk add --no-cache openssl su-exec

COPY /package.json /usr/src/app/package.json
COPY --from=builder /home/circleci/src /usr/src/app/src
COPY --from=builder /home/circleci/dist /usr/src/app/dist
COPY --from=builder /home/circleci/node_modules /usr/src/app/node_modules
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 3000

# Certificato dell'SP: vive nel volume montato su /usr/src/app/certs, generato una sola volta.
ENV METADATA_PUBLIC_CERT="./certs/cert.pem"
ENV METADATA_PRIVATE_CERT="./certs/key.pem"

ENV ORG_ISSUER="https://spid.agid.gov.it/cd"
ENV ORG_URL="http://localhost:3000"
ENV ORG_DISPLAY_NAME="Organization display name"
ENV ORG_NAME="Organization name"

ENV AUTH_N_CONTEXT="https://www.spid.gov.it/SpidL1"

ENV SPID_ATTRIBUTES="address,email,name,familyName,fiscalNumber,mobilePhone"

ENV ENDPOINT_ACS="/acs"
ENV ENDPOINT_ERROR="/error"
ENV ENDPOINT_SUCCESS="/success"
ENV ENDPOINT_LOGIN="/login"
ENV ENDPOINT_METADATA="/metadata"
ENV ENDPOINT_LOGOUT="/logout"

# Nessun default per SPID_TESTENV_URL, SPID_VALIDATOR_URL e SPID_CIE_URL (metadata CIE di preproduzione):
# chi li imposta rende fidato un IdP di test, quindi valgono solo se espliciti (mai in produzione).

ENV USE_HTTPS="false"
#ENV USE_HTTPS="true"
#ENV HTTPS_KEY="/usr/src/app/src/cert/https/cert.key"
#ENV HTTPS_CRT="/usr/src/app/src/cert/https/cert.crt"

ENV SERVICE_PROVIDER_TYPE="public"
#ENV SERVICE_PROVIDER_TYPE="private"
#ENV CONTACT_PERSON_OTHER_VAT_NUMBER="vatNumber"
#ENV CONTACT_PERSON_OTHER_FISCAL_CODE="fiscalCode"
#ENV CONTACT_PERSON_OTHER_EMAIL_ADDRESS="emailAddress"
#ENV CONTACT_PERSON_OTHER_TELEPHONE_NUMBER="telephoneNumber"
#ENV CONTACT_PERSON_BILLING_IVA_IDPAESE="IT"
#ENV CONTACT_PERSON_BILLING_IVA_IDCODICE="02468135791"
#ENV CONTACT_PERSON_BILLING_IVA_DENOMINAZIONE="Destinatario_Fatturazione"
#ENV CONTACT_PERSON_BILLING_SEDE_INDIRIZZO="via [...]"
#ENV CONTACT_PERSON_BILLING_SEDE_NUMEROCIVICO="99"
#ENV CONTACT_PERSON_BILLING_SEDE_CAP="12345"
#ENV CONTACT_PERSON_BILLING_SEDE_COMUNE="nome_citta"
#ENV CONTACT_PERSON_BILLING_SEDE_PROVINCIA="XY"
#ENV CONTACT_PERSON_BILLING_SEDE_NAZIONE="IT"
#ENV CONTACT_PERSON_BILLING_COMPANY="Destinatario_Fatturazione"
#ENV CONTACT_PERSON_BILLING_EMAIL_ADDRESS="email@fatturazione.it"
#ENV CONTACT_PERSON_BILLING_TELEPHONE_NUMBER="telefono_fatture"

# Parte come root solo per il volume dei certificati: entrypoint.sh poi esegue il comando come utente `node`.
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
# Sviluppo con ricarica/debug: sovrascrivi il comando con `yarn dev` (nodemon --inspect).
CMD ["node", "dist/example.js"]
