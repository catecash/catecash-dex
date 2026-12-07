//! Local signing adapter: one JSON request on stdin, one JSON response on stdout.
//! Never pass wallet secrets on the command line, which is visible in process lists.
use catecash_standing_sale_writer::{
    Coin, SignedIntentOffer, SignedOffer, build_intent, buyer_fill, buyer_fill_intent, fund_buyer,
    seller_sign, seller_sign_intent_fill, verify_fill, verify_intent_fill, verify_intent_offer,
    verify_offer,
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
    },
    FundBuyer {
        secret_hex: String,
        source: Coin,
        buyer_pubkey: Vec<u8>,
        buyer_zat: u64,
        fee_zat: u64,
        tip_height: u32,
    },
    BuildIntent {
        secret_hex: String,
        source: Coin,
        intent_hex: String,
        tip_height: u32,
        anchor_zat: u64,
        fee_zat: u64,
    },
    SellerSignIntentFill {
        secret_hex: String,
        seller: [Coin; 2],
        intent_hex: String,
        intent_txid: String,
    },
    VerifyIntentOffer {
        offer: SignedIntentOffer,
    },
    SellerSign {
        secret_hex: String,
        seller: [Coin; 2],
        sale_hex: String,
        expiry_height: u32,
    },
    BuyerFill {
        secret_hex: String,
        offer: SignedOffer,
        buyer: Coin,
        fee_zat: u64,
    },
    BuyerFillIntent {
        secret_hex: String,
        offer: SignedIntentOffer,
        buyer: Coin,
        fee_zat: u64,
    },
    VerifyOffer {
        offer: SignedOffer,
    },
    VerifyFill {
        offer: SignedOffer,
        buyer: Coin,
        raw_hex: String,
    },
    VerifyIntentFill {
        offer: SignedIntentOffer,
        buyer: Coin,
        raw_hex: String,
    },
}

fn key(secret_hex: String) -> Result<SecretKey, String> {
    let bytes: [u8; 32] = hex::decode(secret_hex)
        .map_err(|_| "invalid secret encoding")?
        .try_into()
        .map_err(|_| "invalid secret length")?;
    SecretKey::from_secret_bytes(bytes).map_err(|_| "invalid secret key".into())
}

fn decode_transaction(raw_hex: String) -> Result<String, String> {
    let raw = hex::decode(raw_hex).map_err(|_| "invalid transaction encoding")?;
    if raw.len() > 100_000 {
        return Err("transaction too large".into());
    }
    let mut reader = std::io::Cursor::new(&raw);
    let tx = Transaction::read(&mut reader, BranchId::Catecash)
        .map_err(|_| "invalid Catecash transaction")?;
    if reader.position() as usize != raw.len() {
        return Err("trailing transaction bytes".into());
    }
    let txid = tx.txid().to_string();
    let data = tx.into_data();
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
        Request::DecodeTransaction { raw_hex } => decode_transaction(raw_hex),
        Request::FundBuyer {
            secret_hex,
            source,
            buyer_pubkey,
            buyer_zat,
            fee_zat,
            tip_height,
        } => {
            let raw = fund_buyer(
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
        } => {
            let raw = build_intent(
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
        } => {
            let display_txid: [u8; 32] = hex::decode(intent_txid)
                .map_err(|_| "invalid intent txid encoding")?
                .try_into()
                .map_err(|_| "intent txid must be 32 bytes")?;
            let offer = seller_sign_intent_fill(
                seller,
                &key(secret_hex)?,
                hex::decode(intent_hex).map_err(|_| "invalid intent encoding")?,
                display_txid,
            )?;
            serde_json::to_string(&offer).map_err(|_| "cannot encode intent offer".into())
        }
        Request::VerifyIntentOffer { offer } => {
            verify_intent_offer(&offer)?;
            Ok("true".into())
        }
        Request::SellerSign {
            secret_hex,
            seller,
            sale_hex,
            expiry_height,
        } => {
            let sale = hex::decode(sale_hex).map_err(|_| "invalid sale encoding")?;
            let offer = seller_sign(seller, &key(secret_hex)?, sale, expiry_height)?;
            serde_json::to_string(&offer).map_err(|_| "cannot encode offer".into())
        }
        Request::BuyerFill {
            secret_hex,
            offer,
            buyer,
            fee_zat,
        } => {
            let raw = buyer_fill(&offer, buyer, &key(secret_hex)?, fee_zat)?;
            serde_json::to_string(&hex::encode(raw)).map_err(|_| "cannot encode transaction".into())
        }
        Request::BuyerFillIntent {
            secret_hex,
            offer,
            buyer,
            fee_zat,
        } => {
            let raw = buyer_fill_intent(&offer, buyer, &key(secret_hex)?, fee_zat)?;
            serde_json::to_string(&hex::encode(raw)).map_err(|_| "cannot encode transaction".into())
        }
        Request::VerifyOffer { offer } => {
            verify_offer(&offer)?;
            Ok("true".into())
        }
        Request::VerifyFill {
            offer,
            buyer,
            raw_hex,
        } => {
            let raw = hex::decode(raw_hex).map_err(|_| "invalid transaction encoding")?;
            verify_fill(&offer, &buyer, &raw)?;
            Ok("true".into())
        }
        Request::VerifyIntentFill {
            offer,
            buyer,
            raw_hex,
        } => {
            let raw = hex::decode(raw_hex).map_err(|_| "invalid transaction encoding")?;
            verify_intent_fill(&offer, &buyer, &raw)?;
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
    use catecash_standing_sale_writer::{Coin, build_intent, encode_intent_record};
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
            serde_json::from_str(&decode_transaction(hex::encode(raw)).unwrap()).unwrap();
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
}
