//! Local signing adapter: one JSON request on stdin, one JSON response on stdout.
//! Never pass wallet secrets on the command line, which is visible in process lists.
use catecash_standing_sale_writer::{
    Coin, SignedIntentOffer, SignedOffer, build_intent_for_network, buyer_fill,
    buyer_fill_intent_for_network, fund_buyer_for_network, seller_sign,
    seller_sign_intent_fill_for_network, verify_fill, verify_intent_fill_for_network,
    verify_intent_offer_for_network, verify_offer,
};
use secp256k1::SecretKey;
use serde::Deserialize;
use std::io::{self, Read};
use zcash_primitives::transaction::Transaction;
use zcash_protocol::consensus::BranchId;

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    DecodeTransaction {
        raw_hex: String,
        network: Option<String>,
    },
    FundBuyer {
        secret_hex: String,
        source: Coin,
        buyer_pubkey: Vec<u8>,
        buyer_zat: u64,
        fee_zat: u64,
        tip_height: u32,
        network: Option<String>,
    },
    BuildIntent {
        secret_hex: String,
        source: Coin,
        intent_hex: String,
        tip_height: u32,
        anchor_zat: u64,
        fee_zat: u64,
        network: Option<String>,
    },
    SellerSignIntentFill {
        secret_hex: String,
        seller: [Coin; 2],
        intent_hex: String,
        intent_txid: String,
        network: Option<String>,
    },
    VerifyIntentOffer {
        offer: SignedIntentOffer,
        network: Option<String>,
    },
    SellerSign {
        secret_hex: String,
        seller: [Coin; 2],
        sale_hex: String,
        expiry_height: u32,
        network: Option<String>,
    },
    BuyerFill {
        secret_hex: String,
        offer: SignedOffer,
        buyer: Coin,
        fee_zat: u64,
        network: Option<String>,
    },
    BuyerFillIntent {
        secret_hex: String,
        offer: SignedIntentOffer,
        buyer: Coin,
        fee_zat: u64,
        network: Option<String>,
    },
    VerifyOffer {
        offer: SignedOffer,
        network: Option<String>,
    },
    VerifyFill {
        offer: SignedOffer,
        buyer: Coin,
        raw_hex: String,
        network: Option<String>,
    },
    VerifyIntentFill {
        offer: SignedIntentOffer,
        buyer: Coin,
        raw_hex: String,
        network: Option<String>,
    },
}

fn key(secret_hex: String) -> Result<SecretKey, String> {
    let bytes: [u8; 32] = hex::decode(secret_hex)
        .map_err(|_| "invalid secret encoding")?
        .try_into()
        .map_err(|_| "invalid secret length")?;
    SecretKey::from_secret_bytes(bytes).map_err(|_| "invalid secret key".into())
}

fn network_tag(network: Option<String>) -> Result<u8, String> {
    match network.as_deref().unwrap_or("devnet") {
        "devnet" => Ok(1),
        "testnet" => Ok(2),
        "mainnet" => Ok(3),
        _ => Err("unsupported Catecash network".into()),
    }
}

fn require_devnet(network: Option<String>) -> Result<(), String> {
    if network_tag(network)? == 1 {
        Ok(())
    } else {
        Err("legacy sale is Devnet only".into())
    }
}

fn decode_transaction(raw_hex: String, network_tag: u8) -> Result<String, String> {
    let raw = hex::decode(raw_hex).map_err(|_| "invalid transaction encoding")?;
    if raw.len() > 100_000 {
        return Err("transaction too large".into());
    }
    let mut reader = std::io::Cursor::new(&raw);
    let branch = match network_tag {
        1 => BranchId::Catecash,
        2 => BranchId::CatecashTestnet,
        3 => BranchId::CatecashMainnet,
        _ => return Err("unsupported Catecash network".into()),
    };
    let tx = Transaction::read(&mut reader, branch).map_err(|_| "invalid Catecash transaction")?;
    if reader.position() as usize != raw.len() {
        return Err("trailing transaction bytes".into());
    }
    let txid = tx.txid().to_string();
    let data = tx.into_data();
    if data.consensus_branch_id() != branch {
        return Err("wrong Catecash transaction network".into());
    }
    let bundle = data
        .transparent_bundle()
        .ok_or("missing transparent bundle")?;
    let vin: Vec<_> = bundle
        .vin
        .iter()
        .map(|input| {
            serde_json::json!({
                "txid": input.prevout().txid().to_string(),
                "vout": input.prevout().n(),
                "scriptSig": { "hex": hex::encode(&input.script_sig().0.0) }
            })
        })
        .collect();
    let vout: Vec<_> = bundle
        .vout
        .iter()
        .map(|output| {
            serde_json::json!({
                "valueZat": output.value().into_u64(),
                "scriptPubKey": { "hex": hex::encode(&output.script_pubkey().0.0) }
            })
        })
        .collect();
    Ok(serde_json::json!({
        "txid": txid,
        "expiryheight": u32::from(data.expiry_height()),
        "vin": vin,
        "vout": vout
    })
    .to_string())
}

fn run() -> Result<String, String> {
    let mut input = String::new();
    io::stdin()
        .take(64 * 1024)
        .read_to_string(&mut input)
        .map_err(|_| "cannot read request")?;
    let request: Request = serde_json::from_str(&input).map_err(|_| "invalid request")?;
    match request {
        Request::DecodeTransaction { raw_hex, network } => {
            decode_transaction(raw_hex, network_tag(network)?)
        }
        Request::FundBuyer {
            secret_hex,
            source,
            buyer_pubkey,
            buyer_zat,
            fee_zat,
            tip_height,
            network,
        } => {
            let raw = fund_buyer_for_network(
                network_tag(network)?,
                source,
                &key(secret_hex)?,
                &buyer_pubkey,
                buyer_zat,
                fee_zat,
                tip_height,
            )?;
            serde_json::to_string(&hex::encode(raw))
                .map_err(|_| "cannot encode funding transaction".into())
        }
        Request::BuildIntent {
            secret_hex,
            source,
            intent_hex,
            tip_height,
            anchor_zat,
            fee_zat,
            network,
        } => {
            let raw = build_intent_for_network(
                network_tag(network)?,
                source,
                &key(secret_hex)?,
                hex::decode(intent_hex).map_err(|_| "invalid intent encoding")?,
                tip_height,
                anchor_zat,
                fee_zat,
            )?;
            serde_json::to_string(&hex::encode(raw))
                .map_err(|_| "cannot encode intent transaction".into())
        }
        Request::SellerSignIntentFill {
            secret_hex,
            seller,
            intent_hex,
            intent_txid,
            network,
        } => {
            let display_txid: [u8; 32] = hex::decode(intent_txid)
                .map_err(|_| "invalid intent txid encoding")?
                .try_into()
                .map_err(|_| "intent txid must be 32 bytes")?;
            let offer = seller_sign_intent_fill_for_network(
                network_tag(network)?,
                seller,
                &key(secret_hex)?,
                hex::decode(intent_hex).map_err(|_| "invalid intent encoding")?,
                display_txid,
            )?;
            serde_json::to_string(&offer).map_err(|_| "cannot encode intent offer".into())
        }
        Request::VerifyIntentOffer { offer, network } => {
            verify_intent_offer_for_network(network_tag(network)?, &offer)?;
            Ok("true".into())
        }
        Request::SellerSign {
            secret_hex,
            seller,
            sale_hex,
            expiry_height,
            network,
        } => {
            require_devnet(network)?;
            let sale = hex::decode(sale_hex).map_err(|_| "invalid sale encoding")?;
            let offer = seller_sign(seller, &key(secret_hex)?, sale, expiry_height)?;
            serde_json::to_string(&offer).map_err(|_| "cannot encode offer".into())
        }
        Request::BuyerFill {
            secret_hex,
            offer,
            buyer,
            fee_zat,
            network,
        } => {
            require_devnet(network)?;
            let raw = buyer_fill(&offer, buyer, &key(secret_hex)?, fee_zat)?;
            serde_json::to_string(&hex::encode(raw)).map_err(|_| "cannot encode transaction".into())
        }
        Request::BuyerFillIntent {
            secret_hex,
            offer,
            buyer,
            fee_zat,
            network,
        } => {
            let raw = buyer_fill_intent_for_network(
                network_tag(network)?,
                &offer,
                buyer,
                &key(secret_hex)?,
                fee_zat,
            )?;
            serde_json::to_string(&hex::encode(raw)).map_err(|_| "cannot encode transaction".into())
        }
        Request::VerifyOffer { offer, network } => {
            require_devnet(network)?;
            verify_offer(&offer)?;
            Ok("true".into())
        }
        Request::VerifyFill {
            offer,
            buyer,
            raw_hex,
            network,
        } => {
            require_devnet(network)?;
            let raw = hex::decode(raw_hex).map_err(|_| "invalid transaction encoding")?;
            verify_fill(&offer, &buyer, &raw)?;
            Ok("true".into())
        }
        Request::VerifyIntentFill {
            offer,
            buyer,
            raw_hex,
            network,
        } => {
            let raw = hex::decode(raw_hex).map_err(|_| "invalid transaction encoding")?;
            verify_intent_fill_for_network(network_tag(network)?, &offer, &buyer, &raw)?;
            Ok("true".into())
        }
    }
}

fn main() {
    match run() {
        Ok(response) => println!("{response}"),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use catecash_standing_sale_writer::{
        Coin, build_intent, build_intent_for_network, encode_intent_record,
        encode_intent_record_for_network,
    };
    use secp256k1::PublicKey;

    #[test]
    fn decodes_a_wallet_intent_without_node_rpc() {
        let secret = SecretKey::from_secret_bytes([4; 32]).unwrap();
        let source = Coin {
            txid: [20; 32],
            vout: 0,
            value_zat: 100_000,
            pubkey: PublicKey::from_secret_key(&secret).serialize().to_vec(),
            script_sig: vec![],
        };
        let record = encode_intent_record("SALE", "100", "0", "1000", 100).unwrap();
        let raw = build_intent(source, &secret, record, 50, 2_000, 5_000).unwrap();
        let decoded: serde_json::Value =
            serde_json::from_str(&decode_transaction(hex::encode(raw), 1).unwrap()).unwrap();
        assert_eq!(decoded["expiryheight"], 100);
        assert_eq!(decoded["vin"][0]["vout"], 0);
        assert_eq!(decoded["vin"][0]["txid"], "14".repeat(32));
        assert_eq!(decoded["vout"][1]["valueZat"], 2_000);
        assert_eq!(decoded["vout"][2]["valueZat"], 93_000);
        assert!(
            decoded["vout"][0]["scriptPubKey"]["hex"]
                .as_str()
                .unwrap()
                .starts_with("6a33")
        );
    }

    #[test]
    fn decodes_testnet_intent_only_in_testnet_domain() {
        let secret = SecretKey::from_secret_bytes([4; 32]).unwrap();
        let source = Coin {
            txid: [20; 32],
            vout: 0,
            value_zat: 100_000,
            pubkey: PublicKey::from_secret_key(&secret).serialize().to_vec(),
            script_sig: vec![],
        };
        let record = encode_intent_record_for_network(2, "SALE", "100", "0", "1000", 100).unwrap();
        let raw = build_intent_for_network(2, source, &secret, record, 50, 2_000, 5_000).unwrap();
        let hex = hex::encode(raw);
        assert!(decode_transaction(hex.clone(), 1).is_err());
        let decoded: serde_json::Value =
            serde_json::from_str(&decode_transaction(hex, 2).unwrap()).unwrap();
        assert_eq!(decoded["vout"][1]["valueZat"], 2_000);
        assert_eq!(network_tag(None).unwrap(), 1);
        assert_eq!(network_tag(Some("testnet".into())).unwrap(), 2);
        assert_eq!(network_tag(Some("mainnet".into())).unwrap(), 3);
        assert!(network_tag(Some("zcash".into())).is_err());
    }

    #[test]
    fn decodes_mainnet_intent_only_in_mainnet_domain() {
        let secret = SecretKey::from_secret_bytes([4; 32]).unwrap();
        let source = Coin {
            txid: [20; 32],
            vout: 0,
            value_zat: 100_000,
            pubkey: PublicKey::from_secret_key(&secret).serialize().to_vec(),
            script_sig: vec![],
        };
        let record = encode_intent_record_for_network(3, "SALE", "100", "0", "1000", 100).unwrap();
        let raw = build_intent_for_network(3, source, &secret, record, 50, 2_000, 5_000).unwrap();
        let hex = hex::encode(raw);
        assert!(decode_transaction(hex.clone(), 2).is_err());
        let decoded: serde_json::Value =
            serde_json::from_str(&decode_transaction(hex, 3).unwrap()).unwrap();
        assert_eq!(decoded["vout"][1]["valueZat"], 2_000);
    }
}
