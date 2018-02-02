var FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    _ = require('lodash'),
    async = require('async'),
    Q = require('q'),
    logger = require('winston');

var boolean = {
    toRaw : function(value){
        if (_.isNil(value))
        {
            return null;
        }
        if (value === true)
        {
            return 'Y';
        }
        return 'N';

    },
    fromRaw : function(value){
        if (_.isNil(value))
        {
            return null;
        }
        if (value === 'Y'){
            return true;
        }
        return false;
    }
};


var CONVERTER_MAP = {};
CONVERTER_MAP[FIELD_TYPES.BOOLEAN] = boolean;

function get(type){
    return CONVERTER_MAP[type];
}

function registerConverter(type, converter){
    CONVERTER_MAP[type] = converter;
    logger.debug('Converter registered for type: ', type);
}
module.exports = {
    get : get,
    registerConverter : registerConverter
};