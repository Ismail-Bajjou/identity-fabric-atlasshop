# Identity Fabric AtlasShop

Mise en place d'un Identity Fabric complet (IAM + CIAM + IGA + Federation) pour AtlasShop, une entreprise marocaine **fictive** de vente en ligne.

Projet académique, ENSA Khouribga, 2026-2027. Encadré par Pr. Hind Idrissi.
Réalisé par BAJJOU Ismail, SARIH Yassine, BARADI Youssef et EL FATINE Meryem.

![Boutique AtlasShop](docs/images/boutique-accueil.png)

## Ce que fait le projet

Une ligne modifiée dans le fichier RH crée, adapte ou supprime les accès d'un employé jusque dans les applications.

```mermaid
flowchart LR
  RH[Fichier RH] --> MP[midPoint] --> LDAP[OpenLDAP] --> KC[Keycloak]
  KC <--> P[Portail employés]
  KC <--> B[Boutique]
  GH[GitHub] <--> KC
  TE[TransExpress] <--> KC
```

| Domaine | Réalisation |
|---|---|
| IAM | Annuaire OpenLDAP, connexion unique, second facteur obligatoire, accès par rôle |
| CIAM | Inscription, vérification de l'adresse, consentement, connexion avec GitHub |
| Federation | Entreprise partenaire en OpenID Connect et en SAML 2.0 |
| IGA | Arrivée, mobilité, départ, séparation des tâches, approbation, revue des accès |

Le [rapport complet](docs/rapport.pdf) décrit la conception, les 17 tests et les limites.

| Portail | Partenaire |
|---|---|
| ![Portail](docs/images/portail-accueil.png) | ![TransExpress](docs/images/login-transexpress.png) |

## Les règles de gouvernance

Les règles midPoint sont écrites en XML et **[expliquées une par une ici](midpoint/README.md)**.

| Règle | Effet | Fichier |
|---|---|---|
| Le statut décide de l'accès | Un départ supprime le compte | [hr-resource.xml](midpoint/hr-resource.xml) |
| Le poste donne le rôle | Un changement de poste retire les anciens droits | [roles-and-rules.xml](midpoint/roles-and-rules.xml) |
| Séparation des tâches | Personne ne crée et ne valide un même paiement | [separation-of-duties.xml](midpoint/separation-of-duties.xml) |
| Approbation | Un accès exceptionnel exige un accord | [sales-approval.xml](midpoint/sales-approval.xml) |
| Revue des accès | Un accès devenu inutile est retiré | [access-review.xml](midpoint/access-review.xml) |

## Contenu du dépôt

| Dossier | Contenu |
|---|---|
| `portal/`, `shop/` | Portail des employés et boutique (Node.js, Express) |
| `themes/` | Pages de connexion Keycloak pour AtlasShop et TransExpress |
| `midpoint/` | Ressources, rôles et règles à importer dans midPoint |
| `ldap/` | Structure de l'annuaire et groupes |
| `hr/` | Fichier RH fictif |
| `docs/` | Rapport et images |

## Installation

Prérequis : Docker avec Compose, et environ 8 Go de mémoire pour les conteneurs.

1. Copier `.env.example` sous le nom `.env` et choisir les mots de passe. Laisser les deux secrets `CLIENT_SECRET` pour l'étape 4.
2. Démarrer les services :

   ```
   docker compose up -d --build
   ```

3. Charger l'annuaire avec les fichiers de `ldap/`, dans cet ordre : `structure.ldif`, `test-user.ldif`, `groups.ldif`.
4. Configurer Keycloak (`http://localhost:8080`). **Cette configuration n'est pas incluse dans le dépôt** et se fait à la main :

   | Realm | À configurer |
   |---|---|
   | `corp` | Fournisseur LDAP en lecture seule, mapper de rôles, flux avec OTP obligatoire, client `employee-portal`, fournisseurs `transexpress` et `transexpress-saml`, thème `atlasshop` |
   | `customers` | Inscription, vérification de l'adresse, SMTP `mailpit:1025`, client `shop`, thème `atlasshop` |
   | `partner` | Utilisateurs du partenaire, client `atlasshop`, client SAML, thème `transexpress` |

   Reporter ensuite les secrets des clients `employee-portal` et `shop` dans `.env`, puis relancer `docker compose up -d`.
5. Dans midPoint (`http://localhost:3002/midpoint`), importer les fichiers de `midpoint/` dans cet ordre, en cochant *Overwrite existing object* :
   `hr-resource`, `ldap-resource`, `roles-and-rules`, `separation-of-duties`, `sales-approval`, `access-review`, `hr-sync-task`.
   Avant l'import, remplacer `PUT_LDAP_PASSWORD_HERE` dans une **copie** nommée `ldap-resource-local.xml`, qui est ignorée par Git.

| Service | Adresse |
|---|---|
| Portail | http://localhost:3000 |
| Boutique | http://localhost:3001 |
| midPoint | http://localhost:3002/midpoint |
| Messagerie de test | http://localhost:3025 |
| Keycloak | http://localhost:8080 |

## Limites

Cette maquette est prévue pour un usage local : elle fonctionne en HTTP et ne doit pas être exposée sur Internet. Les autres limites sont décrites au chapitre 9 du rapport.

## Crédits

Keycloak, midPoint, OpenLDAP, PostgreSQL, Mailpit, Node.js. Polices Reem Kufi et Readex Pro (SIL Open Font License).
Toutes les personnes et entreprises citées dans le scénario sont fictives.
